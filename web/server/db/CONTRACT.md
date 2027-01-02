# Database adapter contract

Scholaryx never talks to a database directly. It calls one adapter object.
To plug in your own database, write a file that exports an async factory
and point `config/database.json` at it:

```json
{ "adapter": "./adapters/my-university.js", "custom": { "anything": "you need" } }
```

```js
// adapters/my-university.js
module.exports = async function createAdapter(options, { root }) {
  // options = the "custom" object from database.json
  return { name: 'my-university', findUserByLogin, findUserById /* ...and the methods below */ };
};
```

At startup the server checks only the core methods, `REQUIRED_METHODS` in `server/db/index.js`, and stops with a
message that names the missing ones. They are the methods not marked Optional in the two tables under Methods and
Staff back office, the six message methods from `createMessage` to `deleteMessage`, and the organisation and role
methods. The other methods are not checked at startup; the sections below say what happens without them. The document
template methods are not checked either, but the certificate pages call them directly, so add them too.

## Shapes

Multi-language text is an object keyed by language code, for example
`{ "en": "Academic Transcript", "th": "ใบแสดงผลการเรียน" }`. The shapes below mark such a field `{ en, th }`.
The optional systems further down keep more text of this kind without spelling out the shape: a fee item's,
scholarship call's, activity's, booking resource's, competency type's, evaluation form's and internship company's
`name`, a thesis's and an internship placement's `title`, and similar names staff set up. A user's `name`, a
`Message`'s `name` and `body`, a `File`'s `name` and an API key's, webhook's or calendar link's `name` are plain
text. Store and return every value as given, an object or a string.

| Shape | Fields |
|---|---|
| User | `id, studentId, email, name, faculty, facultyEn, role, passwordHash, createdAt, orgUnitId, roles[]` (see Organisation and roles), plus the fields listed under Accounts (`active, staffFaculties, mustChangePassword, teaching, signedUp, ssoSubject, ssoUnlinked, directoryId, invitedAt, confirmed, advisorId, advisorRecords, twoFactor, lang`). `facultyEn`: the English name of the faculty text, `''` or missing when none was given (postgres column `faculty_en`, added on start) |
| OrgUnit | `id, kind, parentId, code, name { en, th }, subtype, siteCode, active, sort, createdAt, updatedAt` |
| Role | `id, name { en, th }, permissions[], builtIn, requireTwoFactor, idleMinutes, rightIds, grandfathered, createdAt, updatedAt` (`rightIds` and `grandfathered`: see Accounts) |
| Category | `id, name { en, th }, icon, sort` |
| Item | `id, kind ('issued'\|'form'), categoryId, title { en, th }, description { en, th }, icon, file, uses`, and when set (store them as given): `fileName` (the name shown on download), `fields` (the questions of an online form, `server/lib/form-fields.js`), `signing` (`{ advisor, course }`: which teachers must sign before staff can approve; see Optional: teacher signatures) |
| Announcement | `id, title { en, th }, body { en, th }, important, publishedAt` (ISO string), `publicPage` (true: also on the public news page; missing reads as false). Targeted announcements add more fields: see Optional: targeted announcements |
| Request | `id, reference, userId, itemId, status, note, history[], contact, createdAt, updatedAt, item{ id, kind, title { en, th }, icon }` (`contact`: see `createRequest`) |

`kind`: `issued` is a document the university produces for the student (transcript,
certificate). `form` is a blank form the student downloads, fills in and submits.

`status`: `submitted` → `processing` → `approved`, or `attention` when staff need
something from the student, or `cancelled` when the student withdrew it (only from `submitted` or
`attention`; closed), or `rejected` when an approver turned it
down with a reason in `note` (from `submitted` or `processing`; closed, so the student may ask again).
**Open request:** the guard against a second request for the same item (`createRequest`, and `updateRequest` when it moves a
request into an open status) counts only `submitted` and `processing` (the built-in adapters:
`ACTIVE` in `adapters/json.js`, the partial unique index `scx_requests_one_active` in PostgreSQL). `attention`,
`approved`, `cancelled` and `rejected` do not count, so a student whose request waits in `attention` may ask for the same
item again. `history` is
`[{ status, at, note? }]`, plus entries with a `type` that do not change the status: `message`
(`from`: student|staff, `text`), `assign` (`to`, `toName`: who handles it), `form` (`fields`, `answers`:
an online form). Store each entry as given; `updateRequest` with the current status appends one.

## Methods

| Method | Returns | Notes |
|---|---|---|
| `findUserByLogin(identifier)` | User \| null | Match student ID **or** email, case-insensitive |
| `findUserById(id)` | User \| null | |
| `findUsersByStudentIds(ids)` | User[] | Optional. The accounts whose student ID (account number) is in `ids`, case-insensitive, in any order; ids with no account are left out. Used by the class timetable import to look up only the people a file names instead of loading every account. Without it the import asks `findUserByLogin` once per id |
| `createUser({ studentId, email, name, faculty, facultyEn, passwordHash, role, staffFaculties, mustChangePassword, teaching, signedUp, ssoSubject, directoryId, orgUnitId, roles, withheld })` | User | `role` defaults to `student`; every field after it is optional and described under Accounts and Organisation and roles. Never takes `confirmed`, `advisorId`, `advisorRecords`, `twoFactor`, `invitedAt` or `lang` (those arrive through `updateUser`). Throw `ConflictError('studentId'\|'email'\|'ssoSubject'\|'directoryId')` on a duplicate of that value (case-insensitive for the first two) |
| `listAnnouncements({ limit, publicOnly, today })` | Announcement[] | Newest first. `publicOnly` and `today` belong to targeted announcements and are described under Optional: targeted announcements; an adapter without that section ignores both, and then the public news page (`/news`) is not offered |
| `listCategories()` | Category[] | Sorted by `sort` |
| `updateCategory(id, patch)` | Category \| null | Optional (Staff → document categories, the translator). `patch` may hold `name`, `icon`, `sort`; keys not given stay. `null` when there is no such category. Postgres: `scx_categories` |
| `listItems({ q, categoryId, kind, sort, limit })` | Item[] | `sort`: `popular` (by `uses`, most first) or `name` (by the Thai title, then English, Thai collation); the id breaks ties. `compareByName` / `compareByUse` in `server/db/ordering.js` give that order |
| `getItem(id)` | Item \| null | |
| `incrementItemUse(id)` | number \| null | New `uses` count |
| `listRequests(userId, { q, status })` | Request[] | Only that user's requests, newest update first |
| `getRequest(userId, id)` | Request \| null | Must not return another user's request |
| `createRequest({ userId, itemId, contact })` | Request | Throw `ConflictError('itemId')` if an open one (`submitted` or `processing`) exists. `contact` (optional string) is the contact phone and email, already sealed by the server (`server/lib/request-contact.js`): store it as given and return it as `contact` on every Request; never read, log or index it. Requests made before it existed have no `contact`. Postgres: `scx_requests.contact TEXT` |
| `countRequests(userId)` | `{ pending, attention, approved, total }` | `pending` = submitted + processing; `total` counts every request of the person, whatever its status (`cancelled` and `rejected` included) |

### Staff back office

| Method | Returns | Notes |
|---|---|---|
| `listAllRequests({ q, status, limit, offset, sort, faculties, orgUnits })` | Request[] with `student{ id, name, studentId, email, faculty, orgUnitId }` | Every student's requests; `q` also matches student name, number, email. `offset` skips that many (paging); `sort`: `newest` (default, by `updatedAt` desc) or `oldest`. `faculties` (array, optional): a filter that keeps only students of these faculties, names compared with `facultyKey` in `server/lib/access.js` (Unicode NFC, outer spaces removed, inner spaces as one, without case). It is not an access check: the server passes `orgUnits`, and access is decided by `roles`. `orgUnits` (array of unit ids, optional): only students whose `orgUnitId` is one of them (the server passes `scopeUnits()` from `server/lib/access.js`, sub-units included); an empty array matches nobody |
| `getRequestById(id)` | Request \| null (with `student`) | No owner check: only staff routes call it |
| `updateRequest(id, { status, note, entry, from, signers })` | Request \| null | Set status (and note), append `entry` to history. Throw `ConflictError('itemId')` if this would make a second open request (`submitted` or `processing`) for the same item. `from` (optional): change nothing and throw `ConflictError('status')` unless the stored status is still `from`, checked and saved as one step, so two people acting at once cannot undo each other. `signers` (optional, the signer list the caller checked): likewise throw `ConflictError('signers')` unless the stored list still equals it, so an approval never skips a teacher tagged at the same moment |
| `countRequestsByStatus({ faculties, orgUnits })` | `{ submitted, processing, approved, attention, cancelled, rejected }` | `faculties` and `orgUnits` as above |
| `addFile(file, { max, statuses })` | File | `id, requestId, ownerId, kind ('student'\|'issued'), name, mime, size, storeId, sha256, createdAt`. Keep `sha256`: downloads are refused when the stored bytes no longer match it. `statuses` (optional): add nothing and throw `ConflictError('status')` unless the request's status is one of these. `max` (optional): throw `ConflictError('files')` when the request already has that many files of this `kind`. Check both and add as one step (PostgreSQL: lock the request row first), so uploads at the same moment cannot pass the limit |
| `listFiles(requestIds[])` | File[] | Oldest first |
| `updateFileStore(id, storeId)` (optional) | File \| null | Only used by `npm run uploads:organize` to move old files into per-person folders |
| `getFile(id)` | File \| null | |
| `listCancelledFiles()` (optional) | File[] | The `student` files of every `cancelled` request, oldest first. At start-up (and in `npm run uploads:organize`) their stored bytes are deleted; the records stay, so the upload limit still counts them. Without this method, `listAllRequests({ status: 'cancelled' })` and `listFiles` are used |
| `createAnnouncement(a)` / `updateAnnouncement(id, patch)` / `deleteAnnouncement(id)` | Announcement / Announcement \| null / boolean | |
| `createItem(item)` / `updateItem(id, patch)` / `deleteItem(id)` | Item / Item \| null / boolean | `deleteItem` throws `ConflictError('in_use')` when requests use it. Keep the optional Item fields too (see Shapes) |

The bytes of attached files are not in the database. They are in the upload folder
(`data/uploads`, or `SCX_UPLOAD_DIR`) under `storeId`. Back that folder up together with the database.

### Messages from the public contact pages

Visitors write from `/contact`, `/qa` and `/feedback`; staff read and answer them in `/site` → inbox
(`server/lib/messages.js` checks every field before these are called).

| Method | Returns | Notes |
|---|---|---|
| `createMessage(message)` | Message | Store as given |
| `listMessages({ kind, status, published, limit, offset })` | Message[] | Newest first (`createdAt` desc, then `id` desc). Each filter is optional; `published` (boolean) filters only when given |
| `countMessages({ kind, published })` | `{ new, read, answered, closed, total }` | Same optional filters |
| `getMessage(id)` | Message \| null | |
| `updateMessage(id, patch)` | Message \| null | Patch any of `status, answer, answeredBy, answeredAt, published` |
| `deleteMessage(id)` | boolean | |
| `countMessageSendersBefore({ before })` | number | Messages with status `answered` or `closed` whose `answeredAt` (or `createdAt` when never answered) is before the ISO instant `before` and that still hold a `name`, `email`, `phone` or `ipHash` |
| `anonymiseMessageSendersBefore({ before, limit })` | number | Blanks `name`, `email`, `phone` and `ipHash` of at most `limit` of those messages (oldest first) and returns how many; subject, body and answer stay (retention kind `siteMessages`) |

Message: `id, kind ('contact'|'qa'|'feedback'), category, name, email, phone, subject, body,
status ('new'|'read'|'answered'|'closed'), answer, answeredBy (staff name), answeredAt (ISO or null),
published (Q&A shown on /qa), ipHash, createdAt`. `category` is the Q&A topic or the feedback type
(`suggestion`, `praise`, `complaint`). Store the keyed hash `ipHash` as given; never the visitor's address.

### Accounts

User also carries `active` (false = turned off, cannot sign in), `staffFaculties` (null = all faculties,
or an array of faculty names on a staff account; kept and readable, but access comes from `roles`, see Organisation
and roles) and `mustChangePassword`. `createUser` accepts
`staffFaculties` and `mustChangePassword`. `signedUp` (true = made on the self sign-up page of older
versions; nothing makes such accounts any more, but they keep working) is set by `createUser` only;
`updateUser` does not change it. `ssoSubject` (the
university account it is bound to, `<provider>|<id>`, unique, or absent) is kept by `createUser` and `updateUser` (a falsy
value removes it; a taken one throws `ConflictError('ssoSubject')`);
`ssoUnlinked` (true after the university account was taken off, until the person links one again from their own session;
`updateUser` only, false removes it; postgres `scx_users.sso_unlinked`, added on start) keeps a university sign-in from
binding the account again by its email or number: an adapter that does not keep it loses that protection;
`findUserBySsoSubject(subject)` returns that account or null. The university sign-in needs both `findUserBySsoSubject` and
`updateUser` (it binds the account on the first sign-in); without either the server refuses that sign-in.
`directoryId` (the person in the university directory the account was made from or linked to by the account
directory sync, `<provider>:<tenant>|<id>`, unique, or absent) is kept by `createUser` and `updateUser` (a falsy
value removes it; a taken one throws `ConflictError('directoryId')`). Postgres: `scx_users.directory_id TEXT` with a
unique index where it is set. Only accounts that carry it are ever updated or turned off by the sync.
`twoFactor` (null, or an object the server owns: `enabled`, a sealed `pending` or secret, hashed backup codes, a counter)
is the person's two-step sign-in state. `updateUser` replaces the whole value (null clears it); store it as given and
keep `twoFactor.enabled` readable, because `qualityTwoStepUsers` and the sign-in check read it. An adapter that drops it
forgets that a person turned two-step sign-in on. Postgres: `scx_users.two_factor JSONB`. `advisorId` (the advisor's account
id, or null) is set by `updateUser` and by `setAdvisors`; Postgres `scx_users.advisor_id`.
`invitedAt` (ISO time or null) is when an admin last emailed the person an invitation to set their password
(`server/lib/invites.js`); `updateUser` sets it. An invited account has `passwordHash: ''` until the person
sets one from the link.
`confirmed` (array or absent) is the only thing that makes a protected right (`records.*`) of a role assignment
work: `[{ roleId, scopeUnitId, right, token, how, by, caseId, at }]`, where `token` must equal the role's
`rightIds[right]` and `how` is `case`, `first`, `upgrade`, `covered` or `server`. `updateUser` writes it when the patch
has `confirmed`, and whenever a patch has `confirmed` or `roles` it keeps only records whose `(roleId, scopeUnitId)` is
still one of the account's assignments, **in the same write** (both built-in adapters do: `keepConfirmed` in
`server/db/grant-marks.js`; PostgreSQL in one transaction with the user row locked `FOR UPDATE`). An adapter that skips
this lets a confirmation outlive the role assignment it was made for. `createUser` never takes it. A role row
carries `rightIds` (`{ permission: random id }`): `createRole` makes a fresh id for every permission and ignores any
`rightIds` or `grandfathered` it is given, `updateRole`
keeps the id of a permission the role keeps and makes a fresh one for a permission it adds, so a role made again
under an old id, or a right removed and added again, gives nothing until it is confirmed again. A role row also
carries `grandfathered` (array of text): `updateRole` only adds the given values to it (no duplicates, nothing is removed). The legacy `withheld` field
is kept as given but no longer read (`createUser` and `updateUser` accept it; an empty list removes it). `advisorRecords` is the advisor id whose access to the student's record was confirmed;
`updateUser` sets it (falsy removes it), and `setAdvisors` sets it to the advisor for a pair with `confirmed: true` and clears it when the
advisor changes. An advisor's access to the student's records, and the advisor steps of approvals, work only while
`advisorRecords` equals `advisorId` and is not the student's own id (`server/lib/advisor-rule.js`), so a value left from
an earlier advisor gives nobody access. `updateUser` writes `advisorId` and `advisorRecords` only as patched (the
built-in adapters do not clear one when the other changes), and your adapter does the same. The server changes advisors
with `setAdvisors`; if your own code moves a student with `updateUser`, pass `advisorRecords: null` in the same patch,
or the old confirmation counts again when that advisor is set back. PostgreSQL: `scx_users.confirmed JSONB`, `scx_roles.right_ids JSONB`, `scx_roles.grandfathered JSONB`,
`scx_users.withheld JSONB`, `scx_users.advisor_records TEXT`. The confirmations are
cases of the kind `access.grant`; their payload names the accounts, roles, units and rights only.
Teachers also carry `teaching`:
`{ faculties: string[], department, courses: [{ code, name }] }` (`name` is plain text here; createUser accepts it; updateUser patches it, null clears it).

### Optional: account management (admin)

Add these three to turn on the **Accounts** tab in the admin back office. `updateUser` is not in the startup check
(`REQUIRED_METHODS`) but more than that tab depends on it: without it nobody can change their password or reset it by
email, choose a language, turn on two-step sign-in or be invited, the university sign-in is refused, the account directory
sync and admissions enrolment stop, and access grants (`confirmed`) and advisor confirmations (`advisorRecords`) cannot be
saved. An adapter with a fixed set of accounts may leave it out knowing those features are then off.

| Method | Returns | Notes |
|---|---|---|
| `listUsers({ q, role, active, limit, roleId, roleScopeUnitIds, orgUnitId, orgUnitIds, ids, advisorId, advisorRecords, nameOrNumber, strict })` | User[] | `q` matches name, student number, email, faculty; with `nameOrNumber` only name and student number. `orgUnitIds`: only people whose home unit is one of these. `roleId`: only people holding that role (over any unit); with `roleScopeUnitIds` only those holding it over one of these units or with no unit scope (a coarse filter: every caller checks access again with `server/lib/access.js`). `orgUnitId`: only people with that home unit; `null` = people with none yet. `ids`: only these account ids. `advisorId` / `advisorRecords`: only students with that advisor / whose advisor's record access is confirmed for that person (callers check the fields again). `strict` (with `q`): only the whole student ID or the whole email (case-insensitive), or a name whose first word starts with the first word of `q` and, when `q` has a second word, a later word starts with it (the back-office people search) |
| `updateUser(id, patch, { expect })` | User \| null | `null` when there is no such account, or when `expect` is given (`twoFactor`, `passwordHash` or both; any other key is a `TypeError`) and a stored value differs from it: then nothing changes. The comparison and the change are one atomic step, so of two processes that read the same value only one saves. An adapter that ignores `expect` is safe with one server process only. Keys not in `patch` stay. Patch any of `name, email, faculty, facultyEn, role, active, staffFaculties, teaching, passwordHash, mustChangePassword, orgUnitId, roles, invitedAt, lang, ssoSubject, ssoUnlinked, directoryId, advisorId, advisorRecords, twoFactor, withheld, confirmed` (`signedUp` is never patched). `roles` replaces the whole list. A falsy `facultyEn`, `lang`, `teaching`, `orgUnitId`, `ssoSubject`, `directoryId` or `advisorRecords` removes that value. Throw `ConflictError('email')` on a taken email (case-insensitive), `ConflictError('ssoSubject')` on a taken `ssoSubject` and `ConflictError('directoryId')` on a taken `directoryId`. When the patch has `confirmed` or `roles`, also keep only the confirmations that still match one of the account's role assignments, in the same write (see Accounts) |
| `listFaculties()` | string[] | Faculty names in use, for the staff faculty picker: one per `facultyKey`, spaces tidied, sorted for Thai (`uniqueFaculties` in `server/db/ordering.js`) |

### Organisation and roles

One university, then campuses, faculties, departments and programs (`kind`: `university` > `campus` > `faculty` >
`department` > `program`). A unit's parent is exactly one level up; only the university has `parentId: null`, and
there is one. `code` matches `^[a-z][a-z0-9-]{1,29}$` and is unique. `name.en` is required. `subtype` only for
faculties (`faculty`, `institute`, `division`, `school`). `siteCode`: the faculty website the unit is linked to, or
`''`. A closed unit (`active: false`) gives no roles; units are closed rather than deleted.

A role (`id` matches `^[a-z][a-z0-9_]{1,39}$`) is a list of permission keys from `server/lib/permissions.js`.
The built-in roles (`student`, `teacher`, `department_head`, `dean`, `registrar`, `finance`, `staff`, `admin`)
cannot be deleted, and the permissions of `admin` are fixed in code.

A person holds `roles: [{ roleId, scopeUnitId }]`: each role over one unit and everything under it
(`scopeUnitId: null` = held over no unit, so it reaches nobody else's records). `orgUnitId` is the person's home
unit, which decides who covers their requests. `role` stays as the main role for screens and older code (the
server writes it), and `faculty` / `staffFaculties` stay readable, but every access check uses `roles` only
(`server/lib/access.js` → `can()`). `createUser` accepts `orgUnitId` and `roles`.

| Method | Returns | Notes |
|---|---|---|
| `listOrgUnits()` | OrgUnit[] | By `sort`, then English name |
| `createOrgUnit(unit)` | OrgUnit | Store as given (the server checks every field). Throw `ConflictError('code')` on a taken code, `ConflictError('university')` for a second unit without a parent |
| `updateOrgUnit(id, patch)` | OrgUnit \| null | Patch any of `parentId, code, name, subtype, siteCode, active, sort`; sets `updatedAt`. `ConflictError('code')` |
| `deleteOrgUnit(id)` | boolean | Throw `ConflictError('in_use')` while the unit has sub-units, or a person has it as home unit or role scope; throw `ConflictError('api_keys')` while an `active` or `pending` API key is limited to it |
| `listRoles()` | Role[] | |
| `createRole(role)` | Role | `ConflictError('id')` on a taken id. Makes a fresh `rightIds` for every permission and ignores any `rightIds` or `grandfathered` it is given (see Accounts) |
| `updateRole(id, patch)` | Role \| null | Patch any of `name, permissions, requireTwoFactor, idleMinutes, grandfathered`; sets `updatedAt`. A changed `permissions` list keeps the `rightIds` of kept permissions and mints fresh ones for added ones; `grandfathered` only adds values (see Accounts). `null` when there is no such role |
| `deleteRole(id)` | boolean | Throw `ConflictError('in_use')` while anyone holds it |

PostgreSQL: `scx_org_units`, `scx_roles`, `scx_user_roles (user_id, role_id, scope_unit_id)` and `scx_users.org_unit_id`.
Existing data is moved in by `npm run migrate:org-rbac`; the server also does it by itself at start (with a backup)
when there are no units yet, or when an account has no home unit.

### Optional: approvals (the shared approval engine, `server/lib/workflow`)

Add these nine to turn on the approvals inbox, approval flows and hand-overs. Without them those pages, menus
and routes are not there.

| Method | Returns | Notes |
|---|---|---|
| `getWorkflowFlow(type)` | Flow \| null | The flow an admin saved for that kind of case |
| `saveWorkflowFlow(flow)` | Flow | Insert or replace by `type`. `steps: null` = back to the built-in steps |
| `listWorkflowFlows()` | Flow[] | Optional (not one of the nine): every saved flow in one read, for the flow list in the back office. Without it the list asks `getWorkflowFlow` once per kind of case |
| `createCase(c)` | Case | Store as given. `ConflictError('id')` on a taken id, `ConflictError('reference')` on a non-empty `reference` another case already has (the engine then picks another), checked so two starts at once cannot both take it |
| `getCase(id)` | Case \| null | |
| `updateCase(id, patch, { expectedUpdatedAt })` | Case \| null | Patch any of `title, payload, context, version, status, round, steps, history, participants, unitId`; always moves `updatedAt` forward (strictly later than before). With `expectedUpdatedAt` and a case whose `updatedAt` differs: throw `ConflictError('case')` and change nothing, so two approvals at once never both count |
| `listCases({ type, status, subjectUserId, owner, assignee, limit, offset })` | Case[] | Newest `updatedAt` first. `type`, `status`, `assignee`: one value or a list. `owner`: subject or creator. `assignee`: only pending cases with an active step one of these people is an assignee of |
| `listDelegations({ toUserId, fromUserId, at, endedBefore })` | Delegation[] | `at`: only those in effect then (`startsAt <= at < endsAt`). `endedBefore`: `endsAt <= endedBefore` |
| `createDelegation(d)` | Delegation | `ConflictError('id')` on a taken id |
| `deleteDelegation(id)` | boolean | |

Flow: `type, steps, updatedAt, updatedBy`. Case: `id, reference, type, subjectUserId, createdBy, unitId, title {en, th},
payload, context, version, status ('pending' | 'approved' | 'rejected' | 'returned' | 'cancelled'), round, steps
[{ stepId, status, assignees, decisions, dueAt, stuck, stuckReason ('no_holder' | 'only_approver_decided_other_step'; missing = 'no_holder'), … }], history, participants, createdAt, updatedAt`. Store `payload`,
`context`, `steps` and `history` as given (the engine checks them). Delegation: `id, fromUserId, toUserId, startsAt,
endsAt, note, createdAt`.

No new methods or columns for the systems that use the engine (`server/lib/approvals`): a step may carry `onlyIf` (a context key; the
step is skipped when that list is empty), and `history` may hold `{ action: 'effect', key: '<round>:<status>', state: 'done' | 'failed' |
'stuck', code }` entries that record whether what a decision changes was carried out; store both as given. Some cases have a fixed
id (`wf_rq…` for a document request, made from the request id), so `createCase` must throw `ConflictError('id')` for a taken id:
a second start of the same record then changes nothing. Document requests, certificates that need approval and course
registrations are cases of the kinds `requests.document`, `docgen.certificate` and `academics.enrolment`; their `payload`
holds ids and fingerprints only (a certificate's typed values are sealed like an issued document's snapshot).

PostgreSQL: `scx_workflow_flows`, `scx_cases`, `scx_case_assignees (case_id, user_id, step_id)` (the active steps'
people, rewritten with every case change, for the inbox) and `scx_delegations`.

### Optional: teacher signatures

Add these two to let students and staff ask a teacher to sign a request. Requests then carry
`signers` (an array, see `server/lib/signing.js`; store it as given) and the `teacher` role is used. Which signatures
a document needs is the Item's `signing` (see Shapes).

| Method | Returns | Notes |
|---|---|---|
| `setRequestSigners(id, signers, expected, from)` | Request \| null (with `student`) | Replace the list only if the stored one still equals `expected`; otherwise throw `ConflictError('signers')`. `from` (optional): also only while the stored status is still `from`, otherwise throw `ConflictError('status')`, checked and saved as one step (no teacher lands on a request approved or cancelled at the same moment). Also set `updatedAt` |
| `listRequestsForSigner(userId)` | Request[] (with `student`) | Requests where any signer has this `userId`, newest update first |

### Optional: class timetable

Add these six to use the class timetable (who teaches which section, who is enrolled, advisors).
Students can then ask only related teachers to sign. Load it from your registration system with the
CSV import in the admin back office, or return your own data from these methods.

| Method | Returns | Notes |
|---|---|---|
| `replaceTimetableTerm(term, { courses, sections })` | — | Replace that term's sections with these; a section not in the list is deleted with its enrollments (the import route first refuses a file that would drop withdrawn or waitlisted records). A section that stays takes the new `teacherIds` and `schedule` and keeps `seats` and `unitId`; a new one has `seats: null` and its course's `unitId`. Courses are added or updated by `code` and never deleted: an existing one keeps its academic fields (`credits`, `creditPattern`, `prerequisites`, `description`, `active`, and `unitId` when it has one), the given `name` replaces its Thai name when it has Thai letters, otherwise its English name, and `faculty` is replaced when given. A missing term is created |
| `replaceTimetableTerm(…, { confirmed })` | — | Optional third argument, given by the import route when the adapter has `sectionUse`: `confirmed: { sections: string[], enrollments: string[] }` is exactly what the person saw going away (section ids, and `<userId>\n<sectionId>`). In the same transaction, throw `ConflictError('changed')` when anything else would go, and `ConflictError('in_use')` when a section that goes holds more than students, and save nothing. The class code and the planned number of meetings of a deleted section go with it |
| `replaceEnrollments(term, enrollments, { confirmed })` | — | `[{ userId, sectionId }]` replace who is enrolled or auditing in that term; `withdrawn` and `waitlisted` records that are not in the list stay. With `confirmed`, a list of `<userId>\n<sectionId>`, throw `ConflictError('changed')` and save nothing when a row that is not in it would be removed or turned back from `withdrawn` or `waitlisted` to `enrolled` |
| `setAdvisors(pairs)` | — | `[{ userId, advisorId, confirmed? }]`; `findUserById` then returns `advisorId`. A pair with `confirmed: true` and an `advisorId` also sets `advisorRecords` to that advisor; otherwise `advisorRecords` is cleared when `advisorId` changes (and kept when it stays the same). Advisor access needs `advisorRecords` equal to `advisorId` (see Accounts); clearing it on a change stops an old confirmation from counting again if that advisor returns |
| `listTimetableTerms()` | `[{ term, courses, sections, enrollments, importedAt }]` | Counts per term |
| `getTimetable(term)` | `{ term, courses: [{ code, name, faculty }], sections: [{ id, term, courseCode, section, teacherIds, schedule }] }` | |
| `listEnrollments(term, userId)` | string[] | Section ids that student is enrolled in |

### Optional: profile pictures

Add this one to let people upload a profile picture. Without it, the picture buttons are hidden.

| Method | Returns | Notes |
|---|---|---|
| `setUserAvatar(userId, avatar)` | previous avatar \| null | `avatar` is `{ storeId, sha256, size, updatedAt }` or `null` to remove. `findUserById` must then return it as `user.avatar` |

The picture is a WebP file in the upload folder under `storeId`, like attached files.

### Optional: student record photos

Add these four (with `setUserAvatar`) for the student record photo (server/lib/record-photos.js). Without them the
photo routes answer 404. Postgres: `scx_record_photos`.

| Method | Returns | Notes |
|---|---|---|
| `createRecordPhoto(row)` | RecordPhoto | Throw `ConflictError('pending')` when the person already has a row with status `pending` (one pending photo per person) |
| `getRecordPhoto(id)` | RecordPhoto \| null | |
| `listRecordPhotos(userId, { status })` | RecordPhoto[] | One person's rows, newest first; `status` is one value or a list (empty = all) |
| `updateRecordPhoto(id, patch, { fromStatus })` | RecordPhoto \| null | Changes only `status, storeId, avatarStoreId, caseId, decidedAt, decidedBy`; with `fromStatus`, only while the row still has that status (else null) |

RecordPhoto: `id, userId, kind (photo, removal; photo when missing), status (pending, applied, replaced, rejected, withdrawn), storeId, sha256, size, width, height,
avatarStoreId, avatarSha256, avatarSize, crop ({ x, y, size } of the square inside the photo), caseId, createdAt, decidedAt, decidedBy`.
Both files are encrypted WebP files in the upload area `record-photo`, never in `profile`. Rows that are no longer
pending or current keep no files (their store ids are empty, or are kept until a failed deletion is tried again).
`createRecordPhoto` stores the `kind` and `caseId` it is given. A `removal` row has no files; while it is the newest
`applied` row the student has no record photo.

### Optional: passkeys (sign in with fingerprint or face)

Add these five to turn on passkeys. Without them, the fingerprint/face button is hidden and the server
logs a warning.

| Method | Returns | Notes |
|---|---|---|
| `listPasskeys(userId)` | Passkey[] | Newest first |
| `findPasskey(id)` | Passkey \| null | `id` is the credential ID (base64url) |
| `addPasskey(passkey)` | Passkey | Throw `ConflictError('id')` if the ID exists |
| `updatePasskeyUse(id, signCount)` | — | Save the counter and set `lastUsedAt` to now |
| `deletePasskey(userId, id)` | boolean | Only that user's passkey |
| `deleteUserPasskeys(userId)` | number | Optional: all of one person's passkeys (admin resets); how many were removed |
| `countPasskeys(userIds)` | `{ [userId]: number }` | Optional: for the admin account list |

Passkey: `id, userId, publicKey (JWK), alg, signCount, transports[], label, backedUp, createdAt, lastUsedAt`.

`ConflictError` comes from `require('<web>/server/db').ConflictError`.

### Optional: sign-in history

Add these five to keep each known account's sign-in attempts (Profile → My sign-in history). Without them nothing is recorded and the page shows nothing. Postgres: `scx_sign_ins`.

| Method | Returns | Notes |
|---|---|---|
| `addSignIn({ userId, at?, ok, reason, method, ip, device })` | SignIn | `at` defaults to now |
| `listSignIns(userId, { from, to, limit })` | SignIn[] | One person's rows with `from <= at < to` (ISO strings, empty = no bound), newest first, `limit` at most 500 |
| `signInMonths(userId, offsetMinutes)` | `['YYYY-MM', ...]` | Months that have rows for this person, newest first, months counted in the time zone `offsetMinutes` east of UTC |
| `deleteSignInsBefore(iso)` | number | Rows older than `iso`, everyone's; how many were removed |
| `countSignIns({ since })` | `{ total, failed }` | Everyone's rows since `since` (Admin → Overview) |

SignIn: `id, userId, at (ISO), ok, reason (code such as wrong_password, empty when ok), method (password, passkey, sso, two_step), ip, device`. Attempts for an identifier that is not an account are never stored.

### Languages

A person may carry `lang`: the language code they picked in their profile (`en`, `th`, or another code listed in
`server/lib/languages.js`), or `null` for the default language. `updateUser(id, { lang })` sets it (`null` or `''` clears it) and
every method that returns a User returns it. Postgres keeps it in `scx_users.lang`. Which languages are on and the default
language are settings (`languages: { enabled, default }`), not database rows.

### Optional: academic records

Add these nineteen (every row below that is not marked Optional) to use terms, the academic calendar, courses, curricula, sections and enrolments (`server/lib/academics/`).
Without them the academic routes answer 404 (switch the system off in Admin → Systems). The class timetable methods above then read and write the same
records: `term` there is the old `2569/2` form of the term id `2569-2`, and a section id is `<termId>|<courseCode>|<section>`.

| Method | Returns | Notes |
|---|---|---|
| `listTerms()` | Term[] | Oldest first (year, then first day, regular before summer, then code) |
| `saveTerm(term)` | Term | Insert or replace by `id`; keep `createdAt`, set `updatedAt` |
| `deleteTerm(id)` | boolean | Throw `ConflictError('in_use')` while the term has sections; its calendar dates go with it |
| `listCalendarEvents({ termId })` | CalendarEvent[] | All terms when `termId` is empty; by first day |
| `saveCalendarEvent(e)` | CalendarEvent | Insert or replace by `id`; `ConflictError('term')` for a term that does not exist |
| `deleteCalendarEvent(id)` | boolean | |
| `listCourses({ q, unitIds, active, limit, offset })` | Course[] | `q` matches code or either name (case-insensitive); `unitIds` (array) keeps those units only; `active` true/false or empty for all; by code |
| `getCourse(code)` | Course \| null | |
| `saveCourse(c)` | Course | Insert or replace by `code`; keeps `faculty` (the old timetable's faculty name) when not given |
| `listCurricula({ unitIds })` | Curriculum[] | By code |
| `getCurriculum(id)` | Curriculum \| null | |
| `saveCurriculum(c)` | Curriculum | Insert or replace by `id`; `ConflictError('code')` when another curriculum has the code |
| `listSections({ termId, courseCode, courseCodes, ids, teacherId, unitIds, limit, offset })` | Section[] | Every filter optional; `courseCodes` (array) keeps those courses only; `ids` (array) keeps those sections only; `teacherId` is one of `teacherIds`; by course code, then section |
| `listTermIdsWithSections()` | string[] | Optional. The ids of the terms that have at least one section, sorted; without it the current term is found with one `listSections` call per term |
| `getSection(id)` | Section \| null | |
| `saveSection(s)` | Section | Insert or replace by `id`; `ConflictError('term')` / `ConflictError('course')` when either does not exist |
| `deleteSection(id, { unused })` | boolean | Its enrolments, class code and planned number of meetings go with it. With `unused: true` (always given by the route), throw `ConflictError('in_use')` with `uses` as in `sectionUse` and delete nothing while anything belongs to the section, in the same transaction |
| `sectionUse(ids)` | `{ sectionId, uses }[]` | Optional. What belongs to each section, as counts by kind; sections nothing belongs to are left out. Kinds: `students` `waitlist` `registrations` (requests that were sent, not carts) `exams` `attendance` `marks` `assignments` `submissions` `gradeSheets` `scores` `grades` `gradeChanges` `integrity` `evaluations` `absences` `news` `approvals` `signatures`. A new table that keeps a section id must be counted here. Without it only enrolments protect a section, and the class timetable import has no preview |
| `termUse(id)` | `{ [kind]: number }` | Optional. The same for a term: `sections` `registrations` `exams` `attendance` `assignments` `grades` `evaluations` `absences` `assistance` `graduation` `standing` `fees` `scholarships` `activities` `internships`; empty when nothing belongs to it (calendar dates do not count: they go with the term) |
| `searchTeachers({ text, anchor, limit })` | `{ id, name, faculty, orgUnitId }[]` | Optional (not one of the nineteen; without it the teacher search answers 404). Active people who teach at least one section whose name contains `text` (`anchor` `none`), starts with it (`start`) or ends with it (`end`), case-insensitive, `%` `_` `\` taken literally, by name; the filter and the limit run in the database, and no other user field is returned |
| `listSectionEnrollments({ sectionId, userId, termId, status })` | Enrollment[] | Every filter optional; `status` one value or an array |
| `setEnrollment(e, { seats, from, waitlistMax })` | Enrollment | Insert or replace by `sectionId` + `userId`; `termId` comes from the section; `ConflictError('section')` when the section does not exist. With `seats: true` and a status that takes a seat (`enrolled`, `audit`) for someone not already holding one, the section's `seats` are checked and the row written as one step (PostgreSQL: the section row locked `FOR UPDATE`; json: no await between), counting `enrolled` and `audit` rows and the seat holds of registration requests of other people, the way registration counts them; a full section throws `ConflictError('seats')` and writes nothing. With `from`, a list of statuses (`null` in it = no row yet), the row is written only while the person has one of them, else `ConflictError('status')`; with `waitlistMax`, a section that already has that many other `waitlisted` people throws `ConflictError('waitlist_full')`; both are checked and written as one step the same way |
| `removeEnrollment(sectionId, userId, { status })` | boolean | With `status`, only while the row has that status, in one step; else `false` and nothing changes |

Term: `id` (`^[0-9]{4}-[a-z0-9]{1,8}$`, such as `2569-1`), `year`, `code`, `name: { en, th }`, `kind` (`regular` \| `summer`),
`startsOn`, `endsOn` (`YYYY-MM-DD` or null), `status` (`planning` \| `registration` \| `teaching` \| `grading` \| `closed`), `importedAt`, `createdAt`, `updatedAt`.
CalendarEvent: `id, termId, kind, name: { en, th }, startsOn, endsOn, unitId` (null = the whole university).
Course: `code, name: { en, th }, credits, creditPattern, unitId, prerequisites: [code], description: { en, th }, active, faculty`.
Curriculum: `id, code, unitId, name: { en, th }, degree: { en, th }, year, totalCredits, categories: [{ key, name: { en, th }, minCredits }], courses: [{ courseCode, categoryKey, required }], active`.
Section: `id, termId, courseCode, section, teacherIds: [userId], seats (int or null), schedule: [{ day (1 = Monday … 7), start, end, room, kind?, campusId?, building?, roomType? }], unitId`. A meeting keeps the optional `kind` (`C`, `L`, `R`, `S` or `T`), `campusId`, `building` and `roomType` that the timetable import stores; an adapter must store every key of a meeting as given, because `roomMeetings` tells two rooms of the same name apart by `building` and `campusId`.
Enrollment: `sectionId, userId, termId, status` (`enrolled` \| `waitlisted` \| `withdrawn` \| `audit`), `source` (`import` \| `staff` \| `registration`), `at, by`.
The class timetable counts `enrolled` and `audit` only.

To move a timetable kept the old way, add `legacyTimetable()` (`{ terms: { [term]: { courses, sections, enrollments } } }` of the
terms not moved yet, or null) and `markLegacyTimetableMoved(term)`: at start the server copies each term into the academic
records once (after a backup) and marks it moved. Postgres keeps the records in `scx_terms`, `scx_calendar_events`, `scx_courses`,
`scx_curricula`, `scx_sections` and `scx_enrollments`; the old tables are renamed `scx_timetable_*` and left as they were.

### Document templates and issued documents

Certificates and letters made as PDF from templates (`server/lib/docgen`). Built-in templates live in the code; a template
an admin saves (an edited built-in one too) is stored here. A PDF is never stored: an issued document keeps a sealed snapshot
of the filled-in values, and the same PDF is made again from it.

| Method | Returns | Notes |
|---|---|---|
| `getDocTemplate(key)` | Template \| null | |
| `listDocTemplates()` | Template[] | Sorted by key |
| `saveDocTemplate(template)` | Template | Insert or replace by `key`; keeps `updatedAt` and `updatedBy` |
| `createIssuedDocument(doc)` | IssuedDocument | Throw `ConflictError('code')` when the check code exists, `ConflictError('id')` for the id |
| `getIssuedDocument(id)` | IssuedDocument \| null | |
| `getIssuedDocumentByCode(code)` | IssuedDocument \| null | The code as `XXXX-XXXX-XXXX` |
| `listIssuedDocuments({ subjectUserId, templateKey, unitIds, limit, offset })` | IssuedDocument[] | Newest first; `unitIds` keeps documents whose `unitId` is listed |
| `revokeIssuedDocument(id, { by, reason, at })` | IssuedDocument \| null | Only once: a document already revoked comes back unchanged |

Template: `key, name {en,th}, kind, approval ('none' | 'registrar'; a template saved without it needs the registrar), page { size, orientation, margins }, body { en: Block[], th: Block[] }, fields [{ key, name { en, th }, type, required }], updatedAt, updatedBy`.
A document issued after an approval has a fixed id made from the case id, so `createIssuedDocument` must throw `ConflictError('id')` for a taken id.
IssuedDocument: `id, code, templateKey, title {en,th}, subjectUserId, unitId, lang, fingerprint, snapshot (sealed text), issuedBy, issuedAt, source, revokedAt, revokedBy, revokeReason`.
PostgreSQL keeps them in `scx_doc_templates` and `scx_issued_documents`.

### Optional: student records

The student record (`server/lib/records`, system `studentRecords`). Add all twelve to turn it on; without them its page,
menu item and routes are not there. The server seals every value outside the education group with `SCX_RECORDS_KEY`
before calling the adapter: store `sealed` as given, never read, log or index it. History and views hold field names,
never values.

| Method | Returns | Notes |
|---|---|---|
| `getStudentRecord(userId)` | Record \| null | |
| `listStudentRecords({ userIds, limit, offset })` | Record[] | By `userId`; `userIds` keeps only those |
| `saveStudentRecord(record, { expectedVersion })` | Record | `expectedVersion` 0 = insert a new one; otherwise update only if `version` is that number. Else throw `ConflictError('record')` and change nothing. `version` goes up by one with each save |
| `createRecordChange(change)` | Change | `ConflictError('id')` on a taken id; `ConflictError('pending')` when a `change` or `registry` of the same student, kind and group is still pending |
| `createRecordChanges(changes, history)` | Change[] | Optional. All `import` changes of one file and their `history` entries in one write, all or nothing; `ConflictError('id')` on a taken id. Without it the rows are written one by one |
| `getRecordChange(id)` | Change \| null | |
| `listRecordChanges({ userId, status, caseId, kind, limit })` | Change[] | Newest first; `status` one value or a list |
| `updateRecordChange(id, patch, { from })` | Change \| null | Patch any of `status, caseId, decidedAt, sealed`; with `from` (a status or a list) only while the change has one of them, else `null` and nothing changes |
| `applyRecordChange({ changeId, userId, expectedVersion, open, sealed, userPatch, history, decidedAt })` | Record | One write, all or nothing: the change must be `pending` (else `ConflictError('change')`), the record at `expectedVersion` (0 = none yet; else `ConflictError('record')`); saves the record, `users.name` from `userPatch.name` when given, marks the change `applied` and adds the `history` entry |
| `addRecordHistory(entry)` | History | |
| `listRecordHistory(userId, { limit })` | History[] | Newest first |
| `addRecordView(view)` | View | |
| `listRecordViews(recordUserId, { limit })` | View[] | Newest first |

Record: `userId, open (education values, JSON), sealed (text), version, updatedAt` (`open` is keyed by field; the names
`name.th` and `name.en` are among these values). Change: `id, userId, kind ('change' |
'registry' | 'import'), group, fields[], sealed, baseVersion, baseHash, caseId, status ('pending' | 'applied' | 'rejected' |
'returned' | 'withdrawn' | 'stale'), createdBy, createdAt, decidedAt`. History: `id, userId, at, by, action, fields[], changeId`.
View: `id, recordUserId, viewerId, at, what ('record' | 'photo' | 'evidence')`. The approval cases of these changes are of the
kinds `record.change`, `record.evidence`, `record.sensitive`, `record.registry` and `record.import`; their payload holds the
change id, the part of the record and the field names only. PostgreSQL: `scx_student_records`, `scx_record_changes` (the
group in `field_group`), `scx_record_history` (`by` in `by_id`) and `scx_record_views`.

### Optional: protected-access holds

A pause on the protected rights (`P.PROTECTED` in `server/lib/permissions.js`, the student-record rights today) after
someone other than the owner changed an account's sign-in, or after an admin changed a sign-in source
(`server/lib/protected-holds`). Rows are only ever added: a hold ends by its time, or by a `lift` row that
`npm run account-holds` writes on the server. Without both methods nothing is paused.

| Method | Returns | Notes |
|---|---|---|
| `addProtectedHold(row)` | Hold | Store as given. `ConflictError('id')` on a taken id |
| `listProtectedHolds({ since })` | Hold[] | Oldest `at` first, then by id. `since` (ISO, optional): only rows whose `until` is not before it |

Hold: `id, kind ('hold' | 'lift'), userId (an account, or null), source ('sso' | 'directory' | 'mail', or null), reason,
at, until, by, byName, fields[]` (`fields`: the names of the settings that changed, never their values). PostgreSQL:
`scx_protected_holds` (`until` in `until_at`, `by` in `by_id`, `byName` in `by_name`), with no link to `scx_users`, so a
hold outlives a removed account.

### Optional: key check values

A salted, slow check value (`server/lib/vault.js` `checkValue`) of the key that seals the student records, kept with
the data, so a start with a missing or different `SCX_RECORDS_KEY` never makes a new key over sealed records and refuses
record writes with a wrong one (503 `records_key_mismatch`). The value never helps to find the key. Rows are only ever
added. Without both methods the check value lives only in the settings of the private folder.

| Method | Returns | Notes |
|---|---|---|
| `getVaultCheck(name)` | VaultCheck \| null | `name`: `records`, `files` or `twoFactor` (the key each check value belongs to) |
| `addVaultCheck({ name, check, at })` | VaultCheck | Keeps the first row of a name: a second add returns the stored row unchanged |

VaultCheck: `name, check, at`. PostgreSQL: `scx_vault_checks` (`check` in `check_value`).

### Optional: values from before encryption

`server/db/sealed-places.js` lists every place of the database that holds encrypted text (`PLACES`). At start-up the
server encrypts what is not encrypted there; when none is left it notes that in the settings of the private folder
(`sealedOnly`) and refuses such values from then on (`server/lib/sealed-only.js`). Without both methods nothing is
changed or refused: values that are not encrypted are still read.

| Method | Returns | Notes |
|---|---|---|
| `listUnsealedValues({ place, after = null, limit = 200 })` | `{ id, item, value }[]` | `place`: a `name` of `PLACES`. Values that are set and not encrypted, in the order of `id` (by bytes) and `item`; `after: { id, item }` goes on behind that one. `item`: the position in a list (`*` in the place), else 0 |
| `replaceUnsealedValues({ place, changes })` | number changed | `changes`: `{ id, item, from, to }[]`. Replaces only a value that is still `from`, and raises `version` where the place says `versioned` |

### Site mode

`close()` finishes the writes under way and lets go of the database (json: resolves once the last write is on disk;
postgres: ends the pool); the server calls it when it switches between the real and the demo data set. The demo set
is a separate database chosen by `server/lib/site-mode.js` (`dbConfig('demo', database)`): json gets its own `file`,
postgres its own `url` (`options.url` wins over `SCX_DB_URL`). An adapter never shares tables between the two.

### Optional: university pages in the database

`listSiteFiles()` → `[{ path, sha256 }]`, `readSiteFile(path)` → Buffer \| null, `writeSiteFile(path, buffer, sha256)`,
`deleteSiteFiles(pathOrPrefix)` (a prefix ends with `/`). With them the site folder (`data/site`) is a copy of the database
(`server/lib/site-sync.js`); Postgres keeps them in `scx_site_files` (`.json` and `@settings/*` as JSONB, the rest as bytes).

The page files keep every text by language, like the rest of the data:

- `pages/<n>.json` (a post) and `pages/index.json` (the home page): `title { en, th }`, `summary { en, th }`, `blocks[]`, plus
  `slug, categories[], attachments[], cover, published, pinned, createdAt, updatedAt, author` (one language).
- `faculties/<code>/site.json`: `faculty { en, th }`, `intro { en, th }`, `blocks[]`, `pages[{ id, title { en, th }, published, blocks[] }]`,
  plus `code, kind, published, website, contact, cover, lastPage, updatedAt, updatedBy`.
- A block's text: `title { en, th }`; `text` blocks `body { en: string[], th: string[] }`; `list` blocks `groups { en: Group[], th: Group[] }`
  (`{ title, note, items[] }`); `image`/`video` `caption { en, th }`; `map` `place { en, th }` and `address { en: string[], th: string[] }`;
  `contact` `address { en: string[], th: string[] }`. Pictures, links, phone numbers and e-mail addresses are shared by every language.

Files written before (one string per field) are moved once at start-up (`server/lib/site-migrate.js`), per data set: each
such value becomes `{ <language>: value }` (`th` when the page has Thai letters, otherwise `en`) and nothing else in the file
changes, so a moved file may hold one language only, a list's lines as `text { <language>: string }` and an old page's HTML as
`body { <language>: html }` (cleaned by `html-sanitize.js` each time it is read). Readers normalise all of these and the older
form. On the real set the files are first copied to `<backup folder>/site-<time>-before-bilingual/`; without that copy nothing is
moved. With site files in the database, `writeSiteFile` receives the moved pages at the same start, before old post names get
numbers, so a row kept under an old name holds the moved text too.

### Optional: grades

Needed only while the `grades` system is on. Postgres tables `scx_grade_sheets`,
`scx_grade_entries`, `scx_grades`, `scx_grade_changes`, `scx_grade_audit`, `scx_grade_views`; the json file keeps the same rows in
`gradeSheets`, `gradeEntries`, `grades`, `gradeChanges`, `gradeAudit`, `gradeViews`. Both built-in adapters keep these methods in
`adapters/grades-json.js` and `adapters/grades-postgres.js`.

- `getGradeSheet(sectionId)` / `listGradeSheets({ termId, unitIds, status, sectionIds, limit, offset })` (by course code, section).
- `saveGradeSheet(sheet, { expectedVersion })`: 0 inserts; another stored version → `ConflictError('version')`; the saved sheet has `version + 1`. A sheet carries `mode` (`'letter'` or `'su'`; missing reads as `'letter'`), which decides how `termCredits` counts the section's credits (see fees).
- `listGradeEntries(sectionId)` (by user id).
- `saveGradeEntries(sectionId, { sheetVersion, items: [{ entry, expectedVersion }], editor })`: the sheet at another version or not
  `open` → `ConflictError('sheet')` and nothing is written; each item answers `{ userId, ok: true, version }` or `{ userId, ok: false, error: 'entry_changed', current }`;
  `editor` joins the sheet's `editors` without a new sheet version. Postgres: one transaction, the sheet row `FOR UPDATE`.
  An adapter with `saveTogether` also takes `audit` (rows for `addGradeAudit`) in an item and writes them in the same step when the item is saved.
- `publishGrades(sectionId, { sheetVersion, grades, at, by })`: inserts the grades and marks the sheet `published` in one step;
  another version or a sheet not `approved` → `ConflictError('version')`; a second current grade for (user, term, course) → `ConflictError('duplicate')`.
- `createGrades(list)` → `{ created, duplicates: [index] }` (rows that would be a second current grade are left out).
- `getGrade(id)` / `listGrades({ userId, termId, sectionId, courseCode, unitIds, studentUnitIds, letter, status, limit, offset })` (default `status: 'current'`);
  `unitIds` matches the grade's own `unitId`, `studentUnitIds` the student's `orgUnitId` (a student without one never matches).
- `updateGrade(id, patch, { expectedVersion })` and `updateGrades([{ id, patch, expectedVersion }])` (all or none) → `ConflictError('version')`; a second current grade for the same student, term and course → `ConflictError('duplicate')`; the same id twice in one list applies in order, each against the version the earlier item left.
- `countGrades({ termId, unitIds, courseCode })` → `[{ sectionId, letter, count, gpaCount, gpaPoints }]` of current grades; `gpaCount` = rows with `gpa` and numeric stored `points`, `gpaPoints` = their Σ round(points × 100).
- `gradeTracker({ termId, unitIds, status, limit, offset })` → `{ items: [{ section, status, students }], total, counts }`: the term's
  sections in `unitIds` (all when absent) with their sheet status (`open` when there is no sheet yet) and the count of `enrolled`
  students, by course code, section; `counts` = `{ open, submitted, approved, published }` over all matching sections, `total` = rows
  matching `status`. One query (no per-section loop); only the asked page carries student counts.
- `createGradeChange(c)` / `getGradeChange(id)` / `listGradeChanges({ kind, sectionId, userId, status, createdBy, caseId, unitIds, importUnitIds, mine, limit, offset })` /
  `countGradeChanges(filter)` / `updateGradeChange(id, patch, { from })` (patches `status`, `caseId` and `decidedAt`; with
  `from`, a status or a list, only while the change has one of them; another status or an unknown id → `null` and nothing
  changes). `c.unitId` is kept (Postgres column `scx_grade_changes.unit_id`,
  null for changes made before it). A change's place is its section's unit now, or for a change without a section (an import) the
  unit of its case. `unitIds` keeps changes whose place is in the list; `importUnitIds`, when given, decides imports instead
  (`[]` keeps none). `mine: { userId, sectionIds }` keeps that user's own changes in `sectionIds` and their own appeals: with
  `unitIds` it widens the match, alone it is the whole match. `countGradeChanges` takes the same filter, so the total is the true total.
- `addGradeAudit(rows)` / `listGradeAudit({ sectionId, userId, unitIds, except: { userId, sectionIds }, limit, offset })` (newest first; `except` leaves out rows of that user and of those sections) / `countGradeAudit(filter)`;
  `unitIds` keeps rows of sections in those units **and rows without a section** (a grade import writes such rows, and they carry no unit). So `unitIds` is only a scope for a call that also gives a `userId` the caller has already checked access to (`server/lib/grades`): then the rows without a section are that person's own. Do not pass `unitIds` alone as a stand-in for the caller's rights. There is no method to change or delete audit rows.
- `addGradeView(v)` / `addGradeViews([v])` (many views in one write; returns how many) / `listGradeViews({ studentId, limit })`.

Lists return at most 5000 rows a call; the routes ask for 200 at most.

### Optional: course registration

Needed only while the `registration` system is on. Postgres tables `scx_registration_requests`,
`scx_seat_holds`, `scx_enrollment_history`, `scx_section_links`; the json file keeps the same rows in `regRequests`, `seatHolds`, `enrolmentHistory`,
`sectionLinks`. Both built-in adapters keep these methods in `adapters/registration-json.js` and `adapters/registration-postgres.js`.

- `getRegRequest(id)` / `listRegRequests({ userId, termId, status, caseId, source, unitIds, q, limit, offset })` (newest first) / `countRegRequests(filter)` /
  `regRequestCounts(filter)` → `{ status: n }` (the filter without `status`). `unitIds` matches the student's `orgUnitId`, or the request's own `unitId` for an
  import; `q` matches the student number or name.
- `saveRegRequest(r, { expectedVersion })`: 0 inserts; another stored version → `ConflictError('version')`; a second `draft` of the same (user, term) →
  `ConflictError('draft')`; the saved request has `version + 1`. RegRequest: `id, userId, termId, items, exceptions, status, caseId, digest, source, createdBy,
  unitId, expiresAt, version, createdAt, updatedAt`. Every field of an item is kept as given (a draft item may carry `replaces`, the returned requests it takes the place of).
- `holdSeats({ requestId, userId, sectionIds, waiting? })` → `[{ sectionId, ok, full }]`: one transaction with the sections locked; a seat is free while enrolled + audit +
  holds is below `seats`; only free ones are held. Someone already `enrolled` or `audit` there, or with `waiting: true` someone not `waitlisted` there, gets
  `{ ok: false, full: false }` and no hold. `releaseSeats({ requestId, sectionIds? })` → count. `listSeatHolds({ requestId, sectionId, userId, limit, offset })`.
- `sendRegRequest(r, { expectedVersion, seats: [{ userId, sectionIds, waiting? }], allSeats, replaces, newCase })` → `{ request, case, seats: [{ sectionId, ok, full, userId }] }`
  and `closeRegRequest(id, { expectedVersion, status, leave: [{ userId, sectionId, history }] })` → the request. Optional, both or none; without them the
  server calls the methods above one after the other. Each is one transaction. Sending saves the request like `saveRegRequest`, holds the seats like
  `holdSeats`, sets the person's `returned` requests in `replaces` to `withdrawn` and stores `newCase` like `createCase`; with `allSeats: true` and a seat that
  is not free nothing is saved and `request` is `null`. Closing sets the status (another stored version → `ConflictError('version')`), removes the `waitlisted`
  rows in `leave` with one history row for each removed, and releases the request's holds. An adapter that has them also takes `history` (one history row)
  in the options of `setEnrollment` and `removeEnrollment` and writes it in the same step.
- `seatCounts(sectionIds)` → `[{ sectionId, seats, enrolled, audit, held, waitlisted }]` in one query.
- `applyRegistration({ requestId, expectedVersion, items, history: { source, batchId, waitlist, waitlistMax, keepDrops }, at, by })` → `{ request, results }`: one
  transaction with every enrolment change, the request's holds released, open waiting-list offers (no case yet) of a seat now taken set to `stale`, the history rows and the request status (`applied` or `partly_applied`); a section
  full at that moment makes its item `waitlisted` (when `waitlist`), `refused: waitlist_full` when the section already has `waitlistMax` waitlisted
  rows (an integer; left out = no cap), or `refused: section_full`.
- `addEnrolmentHistory(rows)` / `listEnrolmentHistory({ userId, termId, sectionId, limit, offset })` (newest first). There is no method to change or delete history rows.
- `getSectionLink(sectionId)` / `listSectionLinks(sectionIds)` / `saveSectionLink({ sectionId, classCode, updatedAt, updatedBy })` (`classCode` null removes it).
### Optional: exam timetable, special assistance, leave and make-up exams

Needed only while `examTimetable`, `assistance` or `absences` is on. Postgres tables
`scx_exam_slots`, `scx_exam_seats`, `scx_exam_batches`, `scx_assist_requests`, `scx_assist_views`, `scx_absence_requests`; the json file keeps the
same rows in `examSlots`, `examSeats`, `examBatches`, `assistRequests`, `assistViews`, `absenceRequests`. Built-in adapters: `exams-*.js`,
`assistance-*.js`, `absences-*.js`. Records that change concurrently take `{ expectedVersion }` (0 = insert) and throw `ConflictError('version')`.

| Method | Returns | Notes |
|---|---|---|
| `getExamSlot(id)` / `listExamSlots({ termId, sectionIds, unitIds, ids, status, kind, date, batchId, userId, limit, offset })` / `countExamSlots(filter)` | ExamSlot | `userId`: midterm and final slots of sections the person is `enrolled` or `audit` in, make-up slots that list them in `forUserIds`; ordered by date, start, id |
| `saveExamSlot(slot, { expectedVersion })` | ExamSlot | `ConflictError('slot')` for a second midterm or final of a section that is not cancelled. ExamSlot: `id, termId, sectionId, unitId, kind ('midterm' \| 'final' \| 'makeup'), date, start, end, rooms, invigilatorIds, forUserIds, note, status ('draft' \| 'published' \| 'cancelled'), round, batchId, cancel, published, publishedAt, editors, version`; `published` is the snapshot `{ date, start, end, rooms, invigilatorIds, forUserIds, note }` of the last publication, or `null` |
| `replaceExamSeats(slotId, seats)` / `listExamSeats({ slotId, slotIds, userId })` | number / ExamSeat[] | seats `{ slotId, userId, room, seat, extraMinutes, separateRoom }`, replaced in one transaction |
| `examClashes({ termId, unitIds, padMinutes })` | `[{ userId, slotA, slotB }]` | one self-join of the term's slots that are not cancelled, through enrolments and `forUserIds`; times overlap on the same date with each end extended by `padMinutes`; at least one slot in `unitIds`; at most 500 |
| `roomClashes({ termId })` | `[{ slotA, slotB, room, building, campusId }]` | same campus, building and room at overlapping times; at most 500 |
| `createExamBatch(b)` / `getExamBatch(id)` / `updateExamBatch(id, patch, { from })` / `listExamBatches({ termId, unitIds, status, caseId, limit, offset })` | ExamBatch | `from`: statuses the batch must have, else `ConflictError('status')`; a patch for an unknown id → `ConflictError('batch')` |
| `getAssistRequest(id)` / `listAssistRequests({ userId, userIds, status, unitIds, caseId, activeOn, limit, offset })` / `countAssistRequests(filter)` | AssistRequest | `unitIds`: the student's `orgUnitId`; `activeOn`: `validFrom ≤ date ≤ validTo`; `sealed` is stored as given and never read |
| `saveAssistRequest(r, { expectedVersion })` | AssistRequest | |
| `addAssistView(v)` / `listAssistViews({ studentId, requestId, limit, offset })` | AssistView | newest first |
| `getAbsenceRequest(id)` / `listAbsenceRequests({ userId, termId, kind, status, unitIds, caseId, sectionIds, limit, offset })` / `countAbsenceRequests(filter)` | AbsenceRequest | `caseId`: one of `caseIds`; `sectionIds`: any shared section |
| `saveAbsenceRequest(r, { expectedVersion })` | AbsenceRequest | |
### Optional: graduation check, academic standing and competency tests

Needed only while the `graduation`, `academicStanding` or `competency` system is on.
Postgres tables `scx_curriculum_rules`, `scx_graduation_applications`, `scx_academic_standing`, `scx_standing_batches`, `scx_competency_types`,
`scx_competency_batches`, `scx_competency_results`; the json file keeps the same rows in `curriculumRules`, `graduationApplications`,
`academicStanding`, `standingBatches`, `competencyTypes`, `competencyBatches`, `competencyResults`. The methods live in
`adapters/graduation-*.js`, `adapters/standing-*.js` and `adapters/competency-*.js`. Grade views also take `what` `graduation`, `standing` and `transfer`.

- `getCurriculumRules(curriculumId)` / `saveCurriculumRules(rules, { expectedVersion })` (0 inserts; another version → `ConflictError('version')`).
- `getGraduationApplication(id)` / `listGraduationApplications({ userId, status, termId, unitIds, caseId, curriculumId, limit, offset })` (newest first) /
  `countGraduationApplications(filter)` / `saveGraduationApplication(app, { expectedVersion })`: a second `pending` application of one student →
  `ConflictError('open')`; `unitIds` matches the student's unit kept on the application.
- `getStanding(userId, termId)` / `listStanding({ termId, termIds, userId, userIds, unitIds, status, published, batchId, limit, offset })` (`batchId: null` = rows in no batch) /
  `countStanding(filter)` → `{ status: count }` / `saveStandingRows(rows)` (insert or replace by (user, term); a published row is never changed; returns the count) /
  `setStandingBatch({ termId, userIds, batchId })` (skips rows of a batch that is not `draft`, `returned` or `stale`; returns the count moved) /
  `publishStanding(batchId)` (marks every row of that batch that is not yet published as `published` and adds 1 to its `version`; returns the number of rows changed).
- `createStandingBatch(b)` / `getStandingBatch(id)` / `updateStandingBatch(id, patch, { from })` (status not in `from` → `ConflictError('status')`) /
  `listStandingBatches({ termId, unitIds, status, caseId, limit, offset })` / `countStandingBatches(filter)`.
- `listCompetencyTypes()` / `getCompetencyType(key)` / `saveCompetencyType(type, { expectedVersion })`.
- `getCompetencyBatch(id)` / `listCompetencyBatches({ typeKey, unitIds, status, caseId, limit, offset })` / `countCompetencyBatches(filter)` /
  `saveCompetencyBatch(batch, { expectedVersion })`.
- `replaceCompetencyResults(batchId, { batchVersion, results })`: the batch at another version or not `open`/`returned` → `ConflictError('batch')`;
  otherwise the batch's results are replaced by `results` (status `pending`) and the batch version goes up, in one step (Postgres: one transaction,
  the batch row `FOR UPDATE`) → `{ batch, results }`.
- `listCompetencyResults({ userId, userIds, typeKey, batchId, status, limit, offset })` / `settleCompetencyResults(batchId, { status, passed, at })`:
  the batch's `pending` results become `current` (with `passed[resultId]`) or `void`. Every attempt is kept.
### Optional: class lists, credit transfer, thesis and projects, academic integrity

Needed only while `classLists`, `creditTransfer`, `thesis` or `integrity` is on. Both
built-in adapters keep these methods in `adapters/classlists-*.js`, `transfer-*.js`, `thesis-*.js`, `integrity-*.js`; the json file keeps
the rows in `classListViews`, `transferRequests`, `transferCredits`, `theses`, `thesisEvents`, `thesisSubmissions`, `integrityCases`, `integrityViews`.

- `listClassList({ unitIds, level, programType, curriculumId, majorId, admissionYear, sort: 'studentId'|'name', limit, offset })` →
  `{ items: [{ userId, studentId, name: { en, th }, status, cohortGroup }], total }`: active accounts with a student record, filtered on
  the account's `orgUnitId` and the record's open values. `name` is made from the open values `name.en` and `name.th`: a
  missing one takes the other, and without both it is the account's `name`. `status` and `cohortGroup` are the open values
  of the same keys (`null` when empty). `sort: 'name'` orders by the Thai name (with that fallback), then `studentId`;
  otherwise by `studentId`. Postgres uses expression indexes on `open->>'curriculumId'`, `'admission.year'`,
  `'programType'`, `'level'` and `scx_users (org_unit_id, student_id)`.
- `addClassListView(v)` / `listClassListViews({ viewerId, limit, offset })`; `addRecordViews([v])` writes many record views in one insert.
- `getTransferRequest(id)` / `listTransferRequests({ userId, status, caseId, unitIds, limit, offset })` / `countTransferRequests(filter)` /
  `saveTransferRequest(r, { expectedVersion })` (0 inserts; `ConflictError('version')`, `ConflictError('draft')` for a second draft of a student).
- `createTransferCredits(list)` / `getTransferCredit(id)` / `listTransferCredits({ userId, status, requestId })` /
  `voidTransferCredit(id, { by, at })` (null when not `current`).
- `getThesis(id)` / `listTheses({ userId, unitIds, status, personId, caseId, limit, offset })` / `countTheses(filter)` / `saveThesis(t, { expectedVersion })`;
  `personId` matches an advisor or an internal committee member.
- `getThesisEvent(id)` / `listThesisEvents({ thesisId, thesisIds, status, caseId })` / `saveThesisEvent(e, { expectedVersion })`.
- `createThesisSubmission(s)` (`ConflictError('pending')` while one is pending) / `getThesisSubmission(id)` / `listThesisSubmissions({ thesisId, caseId, status })` /
  `updateThesisSubmission(id, patch, { from })` (patches `status` and `decidedAt`; `from` is one status; another status or an
  unknown id → `null` and nothing changes).
- `getIntegrityCase(id)` / `listIntegrityCases({ studentId, reportedBy, status, unitIds, caseId, dueBefore, outcomeCodes, limit, offset })` / `countIntegrityCases(filter)` /
  `saveIntegrityCase(c, { expectedVersion })`; `addIntegrityView(v)` / `listIntegrityViews({ integrityId, studentId, limit })`.
  `outcomeCodes`: only cases whose `outcome.code` is in the list.
  Sealed values (`sealed`, `statement`, `outcome.sealed`) are stored as given and never read or indexed by the adapter.

### Optional: attendance

Needed only while `attendance` is on. Postgres tables `scx_attendance_sessions`,
`scx_attendance_marks`, `scx_attendance_changes`, `scx_attendance_plans`, `scx_attendance_warnings`; the json file keeps the same rows in
`attendanceSessions`, `attendanceMarks`, `attendanceChanges`, `attendancePlans`, `attendanceWarnings`. Built-in adapters: `attendance-*.js`.

- `getAttendanceSession(id)` / `listAttendanceSessions({ sectionId, sectionIds, status, endsBefore, limit, offset })` (newest date first) /
  `countAttendanceSessions(filter)` / `saveAttendanceSession(s, { expectedVersion })` (0 inserts; another version → `ConflictError('version')`;
  a second `open` session of a section → `ConflictError('session_open')`, Postgres: partial unique index). `secret` is stored and never sent.
- `checkIn({ sessionId, sectionId, userId, status, at, deviceHash })`: one insert while the session is `open` → `{ ok: true, mark }`;
  otherwise `{ ok: false, reason: 'already', mark }`, `{ ok: false, reason: 'device_used' }` (unique session + device) or `{ ok: false, reason: 'not_open' }`.
- `listAttendanceMarks({ sessionId, sectionId, userId, limit, offset })`; `saveAttendanceMarks(sessionId, { items: [{ mark, expectedVersion }], changes })`:
  one transaction, per item `{ userId, ok, version }` or `{ userId, ok: false, error: 'mark_changed' }`, change rows only for items written, session `counts` recomputed.
- `closeAttendanceSession({ sessionId, expectedVersion, missing: [{ userId, status, source }], at, by })`: one transaction, missing marks inserted
  (never overwritten), status `closed`, `counts`; not `open` or another version → `ConflictError('version')`.
- `attendanceTotals({ sectionId | sectionIds | userId | userIds, termId, enrolledOnly })`: one aggregate over `closed` sessions → `[{ sectionId, userId, present, late, absent, excused }]`; `userIds` (at most 500) keeps only those people (the advisors system reads the levels of a chunk of students with it); `enrolledOnly: true` keeps only marks whose person is still `enrolled` or `audit` in that section now (a withdrawn or dropped course is left out).
- `listAttendanceChanges({ sessionId, sectionId, userId, excludeUserId, limit, offset })` (newest first, append only; `excludeUserId` leaves that user's rows out) / `countAttendanceChanges(filter)` (the same filter).
- `getAttendancePlan(sectionId)` / `listAttendancePlans(sectionIds)` / `saveAttendancePlan({ sectionId, plannedSessions, updatedBy })` (`plannedSessions` null removes the row).
- `addAttendanceWarnings(rows)` → the rows inserted (an existing section + user + level is skipped) / `listAttendanceWarnings({ userId, sectionId, sectionIds, termId,
  unitIds, level, since, limit, offset })` (newest first) / `countAttendanceWarnings(filter)`.

### Optional: assignments

Needed only while `assignments` is on. Postgres tables `scx_assignments`,
`scx_submissions`, `scx_submission_events`; the json file keeps the same rows in `assignments`, `submissions`, `submissionEvents`.
Built-in adapters: `assignments-*.js`. Files themselves live in the private upload folder, never in the database.

- `getAssignment(id)` / `listAssignments({ sectionId, sectionIds, termId, status, publishedSince, dueFrom, dueTo, limit, offset })` (by `dueAt`, then id) /
  `countAssignments(filter)` / `saveAssignment(a, { expectedVersion })` (0 inserts; another version → `ConflictError('version')`) /
  `deleteAssignment(id, { expectedVersion })` (drafts only, otherwise `ConflictError('not_draft')`; its submissions go too).
- `getSubmission(assignmentId, userId)` / `listSubmissions({ assignmentId, assignmentIds, userId, status, limit, offset })` / `countSubmissions(filter)` /
  `saveSubmission(s, { expectedVersion, event })`: the submission and its event in one transaction (`ConflictError('version')`).
- `saveScores(assignmentId, { items: [{ submission, expectedVersion }], events })`: one transaction, per item `{ userId, ok, version }` or
  `{ userId, ok: false, error: 'submission_changed' }`; events only for items written.
- `submissionCounts(assignmentIds)`: one aggregate, one row per id asked → `[{ assignmentId, submitted, late, returned, scored }]`.
- `addSubmissionEvents(rows)` / `listSubmissionEvents({ assignmentId, userId, what, since, limit, offset })` (newest first, append only).

### Optional: problem reports

Needed only while `issues` is on. Postgres tables `scx_issues` and `scx_issue_events`; the json file keeps
`issues` and `issueEvents`. Built-in adapters: `issues-*.js`. Every list is paged in the database (`limit`, `offset`): `listIssues` newest first, `listIssueEvents` oldest first. Counts and the overdue filter run in the database.

- `addIssue(issue, event)`: one transaction — the issue (`ref` unique, `IS-` + 8 Crockford base32) and its first event; a ref clash → `ConflictError('ref')` (the caller retries ≤ 3).
- `getIssue(id)` / `getIssueByRef(ref)`.
- `listIssues({ unitIds, reporterId, assigneeId, unassigned, status, category, priority, overdueAt, q, from, to, updatedSince, limit, offset })` / `countIssues(filter)`: `status` is one value or a list;
  `updatedSince` keeps issues touched since then; `overdueAt` keeps issues still open (`new`, `assigned`, `in_progress`, `waiting`) whose `dueAt` is before it; `q` is a whole ref or part of the title; `from`/`to` bound `createdAt` (`to` excluded).
- `saveIssue(issue, { expectedVersion, events })`: one transaction; another version → `ConflictError('version')`; the events are appended in the same transaction.
- `appendIssueEvents(issueId, { expectedVersion, events })`: one transaction — appends the events while the issue is still at that version, without changing the issue (no new `version`, no new `updatedAt`); another version → `ConflictError('version')`; returns the issue as stored. Used for internal notes, so the reporter sees no trace of them.
- `listIssueEvents({ issueId, issueIds, internal, what, since, photoId, limit, offset })`: oldest first, and events with the same time in the order they were written; `internal: false` leaves out internal notes; `what` is one kind or a list; `since` keeps events from then; `photoId` keeps events that name that photo.
- `issueCounts({ unitIds, from, to, now })`: one aggregate → `[{ unitId, category, status, count, overdue, ratingSum, ratingCount, resolveHoursSum }]`.
- `closeResolvedIssues({ before, at })`: one transaction — every `resolved` issue with `resolvedAt < before` becomes `closed` with one event (`by: 'system'`); returns the count.
- `issuePhotoUse({ ids })`: the given photo ids that any issue or event still names (cleanup and the unused-file count).

### Optional: teaching evaluation

Needed only while `evaluation` is on. Postgres tables `scx_evaluation_forms`,
`scx_evaluation_rounds`, `scx_evaluation_tallies`, `scx_evaluation_done`; the json file keeps the same rows in `evaluationForms`, `evaluationRounds`,
`evaluationTallies`, `evaluationDone`. Built-in adapters: `evaluation-*.js`. **Anonymity:** no row may link a person to an answer. A tally holds counts
per option per question and the comments (no time, no person); a done flag holds round, section, person and `counted` only (no time, and the json file
keeps the flags sorted by round, section and person, never in answer order). Both are written in one transaction and nothing else is stored, logged or returned.

- `getEvaluationForm(key)` / `listEvaluationForms()` / `saveEvaluationForm(f, { expectedVersion })` (0 inserts; another version → `ConflictError('version')`).
- `getEvaluationRound(id)` / `listEvaluationRounds({ termId, status, unitIds, createdBy, limit, offset })` (newest first) / `countEvaluationRounds(filter)` /
  `saveEvaluationRound(r, { expectedVersion })`.
- `publishEvaluationRound({ roundId, expectedVersion, unitIds, sectionIds, at })`: one transaction — the `pending` round becomes `published` and one tally
  with `n = 0` is made per section (copied from the section row); a section already in a `pending`/`published`/`closed` round of the term →
  `ConflictError('round_overlap')`.
- `cancelEvaluationRound({ roundId, expectedVersion, at })`: one transaction — `cancelled` and its tallies removed (`ConflictError('already_open')` once a done flag exists).
- `closeEvaluationRound({ roundId, at })`: one transaction — a `published` round becomes `closed`; every tally gets the section's teachers now
  (`teacherIds`), the `enrolled` count and `closed: true`. Anything else → `null`.
- `evaluationTargets({ userId, termId })`: the person's tallies in `published`/`closed` rounds of sections they are `enrolled` in →
  `[{ roundId, sectionId, termId, opensAt, closesAt, status, done }]`.
- `evaluationPending({ userId, sectionIds, now })`: one query — the asked section ids with a tally whose round is `published`/`closed` and opened by `now`,
  the person `enrolled`, and no done flag (the grade lock).
- `recordEvaluation({ roundId, sectionId, userId, counted, answers, comment })` → `{ done: true, counted }`: one transaction — the done flag (`ConflictError('done')` when present,
  `ConflictError('tally')` without a tally); when `counted` and the tally is not closed yet, `n + 1`, one count per answered option (1–5) and the comment
  inserted at a crypto-random place; a closed tally is never changed and the flag is stored and answered with `counted: false`.
- `listEvaluationTallies({ roundId, roundIds, sectionIds, unitIds, termId, courseCode, teacherId, minN, closed, released, sheets, limit, offset })` /
  `countEvaluationTallies(filter)` / `getEvaluationTally(roundId, sectionId)`. `released: true` keeps closed tallies of closed rounds with
  `n ≥ minResponses`; with `sheets: true` also only sections whose grade sheet is `published`.
- `evaluationTotals(filter)`: the same filter as `listEvaluationTallies` summed in one pass → `{ sections, n, roundIds, answers: { questionKey: [c1, c2, c3, c4, c5] } }`
  (the combined figures of the results page).
- `evaluationProgress({ roundId, by: 'unit' | 'section', unitIds, limit, offset })`: one aggregate → `[{ unitId, done, eligible }]` or
  `[{ sectionId, courseCode, section, done, eligible }]` ordered by the id; `limit`/`offset` page it. Tally rows also carry the section number as `section`.

### Optional: advisors

Needed only while `advisors` is on. The advisor link stays `users.advisorId` + `users.advisorRecords`
(confirmed when both name the same advisor); there is no second advisor store. Postgres tables `scx_advisor_appointments`, `scx_advisor_notes`, `scx_advisor_flags` and the
index `scx_users_advisor_idx`; the json file keeps the same rows in `advisorAppointments`, `advisorNotes`, `advisorFlags`. Built-in adapters: `advisors-*.js`.
A student is an active account with the `student` role (or, for an account with no role rows and no home unit, the older `role = 'student'`).

- `listAdvisees({ advisorId, userId, q, flagged, flaggedSince, limit, offset })` / `countAdvisees(filter)`: active students whose confirmed advisor is `advisorId`, by name, each
  `{ id, studentId, name, email, orgUnitId, advisorId, advisorRecords, flag }`; `flag` = `{ termId, lowGpax, absence, flaggedAt, checkedAt }` only when the flag row names the current confirmed advisor.
- `listAdvisingStudents({ unitIds, advisor: 'any' | 'none' | 'unconfirmed', flagged, q, limit, offset })` / `countAdvisingStudents(filter)`: the office list by student `orgUnitId`, one query.
- `advisingCounts({ unitIds })` → `{ students, withAdvisor, unconfirmed, flagged }`, one aggregate.
- `advisorLoads({ unitIds, since, limit, offset })` → `[{ advisorId, advisees, flagged, meetings, lastNoteOn, total }]` (most advisees first; `meetings` = `held` times since `since`; `total` = all advisors), one query.
- `studentsForRisk({ afterId, limit })`: active students with a confirmed advisor and `id > afterId` (binary order), by id.
- `saveAdvisorFlags(rows)`: upsert of at most 500 `{ userId, advisorId, termId, lowGpax, absence, at }` in one statement; `flaggedAt` keeps its value while the same advisor stays flagged,
  becomes `at` when a run of flags begins and `null` without a flag. Returns the user ids whose `flaggedAt` became set. No GPA, letter or percentage is stored.
- `getAdvisorAppointment(id)` / `listAdvisorAppointments({ advisorId, studentId, status, from, to, since, limit, offset })` (by `startsAt`; `since` = booked or cancelled since) /
  `countAdvisorAppointments(filter)` / `saveAdvisorAppointment(a, { expectedVersion })` (0 inserts; another version → `ConflictError('version')`). Appointment: `id, advisorId, studentId, date, start, end,
  startsAt, endsAt, mode, place, link, topic, status, cancelledBy, cancelledAt, bookedBy, bookedAt, version, createdAt`.
- `addAdvisorAppointments(advisorId, rows)`: at most 100 in one transaction after `pg_advisory_xact_lock(hashtext('ava|' || advisorId))`; a time that overlaps a not-cancelled time of the advisor
  (or another row) → `ConflictError('overlap')` and nothing is written.
- `bookAdvisorAppointment({ id, studentId, topic, at, maxBooked })`: one update while the time is `open`, has no student and starts after `at`, and the student has fewer than `maxBooked` future
  `booked` times (Postgres: under a per-student advisory lock); else `ConflictError('taken')` or `ConflictError('too_many')`.
- `getAdvisorNote(id)` / `listAdvisorNotes({ studentId, advisorId, shared, since, limit, offset })` (newest first) / `countAdvisorNotes(filter)` / `saveAdvisorNote(n, { expectedVersion })`.
  Note: `id, studentId, advisorId, appointmentId, on, kind, sealed, shared, version, createdAt, updatedAt`. `sealed` is sealed by the server with the records key: store it as given, never
  index or log it. Notes are never deleted.
- `lastAdvisorNotes({ advisorId, studentIds })` → `[{ studentId, lastOn }]`, one aggregate.
### Optional: feedback

Needed only while `feedback` is on. Postgres table `scx_feedback`; the json file keeps the same rows in `feedback`
(sorted by the random `id`, never by send order). Built-in adapters: `feedback-*.js`. **Anonymity:** an anonymous item (`anonymous: true`) has `senderId: null` (Postgres check
`anonymous ⇒ sender_id IS NULL`), a `followHash` (sha256 of the follow code, unique) and no instant: items carry the date `createdOn` only, and `updatedAt` is set only by staff actions.
Named and anonymous items have the same shape. Nothing else is written for an anonymous send.

- `addFeedback(item)`: insert only (`ConflictError('id')`, `ConflictError('follow')` on a hash clash); an anonymous item with a `senderId` is refused. Items start at `version` 1.
- `getFeedback(id)` / `findFeedbackByFollow(hash)`.
- `listFeedback({ unitIds, status, topic, anonymous, senderId, q, from, to, updatedSince, limit, offset })` (`createdOn` descending, then `id`; `q` matches the subject without regard to case;
  `from`/`to` are dates; `updatedSince` is an ISO instant that keeps only items a staff action updated at or after it) / `countFeedback(filter)`.
- `saveFeedback(item, { expectedVersion })`: staff actions only; writes `unitId`, `status`, `closedReason`, `replies`, `updatedAt`, `closedOn`; another version or a missing item → `ConflictError('version')`.
- `feedbackCounts({ unitIds, from, to })`: one aggregate → `[{ unitId, topic, status, count }]`.
### Optional: room and equipment booking

Needed only while `bookings` is on. Postgres tables `scx_booking_resources`,
`scx_bookings`, `scx_booking_slots`; the json file keeps the same rows in `bookingResources`, `bookings`, `bookingSlots`. Built-in adapters: `bookings-*.js`.
**No double booking:** a booking holds one slot row per 15-minute step (rooms, `'YYYY-MM-DDTHH:MM'` local) or per day (equipment, `'YYYY-MM-DD'`)
while it is `pending`, `approved` or `checked_out`; the primary key (resource, slot) is the guard, so two bookings can never hold the same slot.
A booking `returned` with `releaseAfter` also keeps its rows up to that date (the server passes yesterday, so today and later are free).

- `getBookingResource(id)` / `listBookingResources({ unitIds, kind, active, campusId, q, ids, timetableRoom, bookable: { student, unitIds }, limit, offset })`
  (by code, case-insensitive; `bookable` keeps active resources the person may book: `audience = 'all'` for students, and `unitOnly` ones only when their unit
  is in `unitIds`) / `countBookingResources(filter)` / `saveBookingResource(r, { expectedVersion })` (0 inserts; another version → `ConflictError('version')`;
  the same code in the same unit, case-insensitive → `ConflictError('code')`).
- `createBooking(booking, slots, { maxActive, now, resourceVersion })`: one transaction — `pg_advisory_xact_lock(hashtext('bk|' || user_id))`, with `resourceVersion`
  the resource must be active and at that version (postgres: `FOR SHARE`; else `ConflictError('resource')`), the booker's `checked_out`
  bookings plus `pending`/`approved` ones ending after `now` must be fewer than `maxActive` (else `ConflictError('too_many')`), the booking is inserted and
  all slots are inserted with `ON CONFLICT DO NOTHING`; fewer inserted than given → rollback and `ConflictError('slot_taken')`. Json: every slot is checked and
  inserted with no `await` in between.
- `setBookingStatus({ id, expectedVersion, status, patch, releaseAfter })`: one transaction; another version → `ConflictError('version')`; a status without
  slots deletes the booking's slot rows; `returned` with `releaseAfter` deletes only the rows of days after that date.
- `getBooking(id)` / `listBookings({ resourceId, resourceIds, unitIds, userId, status, kind, from, to, caseId, ids, endsBefore, endsAfter, startsBefore,
  decidedSince, cancelledSince, order, limit, offset })` (by `startsAt`, then id; `order: 'desc'` reverses; `from`/`to` are instants overlapping the span) /
  `countBookings(filter)`.
- `busySlots({ resourceId, from, to })`: the slots of `pending`, `approved` and `checked_out` bookings between the dates `from` and `to` (inclusive) → `[{ slot, status }]`, one query.
- `dueBookings({ status, kind, startsBefore, endsBefore, endsAfter, limit })`: job input, by `startsAt`.
- `roomMeetings({ termIds, campusId, building, room })` or `roomMeetings({ termIds, rooms: [{ campusId, building, room }] })`: one query over the sections'
  weekly schedule — meetings in the same room (trimmed, case-insensitive) and, when both sides name them, the same building and campus →
  `[{ sectionId, courseCode, section, termId, day, start, end, room, building, campusId }]` (at most 500 per room asked).

### Optional: fees

Needed only while `fees` is on. Postgres tables `scx_fee_items`, `scx_fee_rules`,
`scx_fee_invoices`, `scx_fee_entries`, `scx_fee_payments`, `scx_fee_receipts`, `scx_fee_credits`, `scx_fee_plans`, `scx_fee_batches`, `scx_fee_counters`,
`scx_fee_runs`, `scx_fee_run_diffs`; the json file keeps the same rows in `feeItems`, `feeRules`, `feeInvoices`, `feeEntries`, `feePayments`, `feeReceipts`,
`feeCredits`, `feePlans`, `feeBatches`, `feeCounters`, `feeRuns`, `feeRunDiffs`. Built-in adapters: `fees-*.js`.
**Money:** every amount is an integer number of satang (minor units) that passes `money.isAmount` (`BIGINT` in postgres, never `NUMERIC`, `REAL` or a float);
sums are integers. **Ledger:** `scx_fee_entries` is append only (no update or delete method exists); each student's entries carry `seq` 1, 2, 3… and
`hash = sha256(prev_hash + canonical(entry))`, so an edited row breaks the chain. An invoice's outstanding amount is the sum of its entries (charges
positive, payments and credits negative, reversals the opposite of the entry they reverse). **Every money write** runs in one transaction after
`pg_advisory_xact_lock(hashtext('fee|' || student_id))` (json: no `await` between check and write) and is idempotent by its key: a repeated key returns
the first row with `existing: true`. **Numbers:** invoice and receipt numbers come from `scx_fee_counters` (kind, prefix) inside the same transaction, so
they are gapless and unique; the `number` argument is the spec `{ key, head, tail, width }` from `ledger.numberSpec`.

- `getFeeItem(id)` / `listFeeItems({ unitIds, kind, active, q, ids, limit, offset })` (by code) / `countFeeItems(filter)` / `saveFeeItem(item, { expectedVersion })`
  (0 inserts; another version → `ConflictError('version')`; the same code, case-insensitive → `ConflictError('code')`).
- `getFeeRule(id)` / `listFeeRules({ termId, itemId, unitIds, active, limit, offset })` / `countFeeRules(filter)` / `saveFeeRule(rule, { expectedVersion })` (as items).
- `termCredits({ termId, userIds })`: one aggregate over the section enrolments of the term (≤ 500 ids; `enrolled` or `audit`) → `Map<userId, { gd, su, au }>`
  in tenths of a credit: for each enrolment the course's `credits` in tenths go to `au` when the enrolment status is `audit`; else to `su` when the section's grade sheet has `mode` `'su'`;
  else to `gd` (a section without a sheet counts as `gd`).
- `studentsForBilling({ unitIds, afterId, limit })`: active students (by id, byte order) after `afterId` → `[{ id, orgUnitId, admitYear }]`, one query.
- `issueFeeInvoice(inv)`: one transaction — a known `sourceKey` returns the existing invoice; else the next number, the invoice and its `charge` entry, and for a
  `term` invoice every `waiting` credit of the student and term applied up to the outstanding → `{ invoice, existing, applied }`. Lines are checked
  (`amountSatang = quantity × unitSatang`, total = sum, 1–30 lines) or `ConflictError('lines')`.
- `cancelFeeInvoice({ id, expectedVersion, by, at, reason, replacement })`: another version → `ConflictError('version')`; already cancelled →
  `ConflictError('already_cancelled')`; a pending or confirmed payment → `ConflictError('has_payments')`; else each applied credit of the invoice has
  its `credit` entry reversed and goes back to `waiting`, the charge is reversed, open plans are cancelled and an optional replacement invoice is issued
  in the same transaction → `{ invoice, replacement }`.
- `getFeeInvoice(id)` / `getFeeInvoiceByNumber(number)` / `getFeeInvoiceBySource(sourceKey)` / `listFeeInvoices({ studentId, studentIds, unitIds, termId, kind,
  status, outstanding, overdueOn, q, issuedSince, ids, limit, offset })` (newest first) / `countFeeInvoices(filter)`: invoices carry `chargedSatang`,
  `paidSatang`, `creditSatang`, `pendingSatang` and `outstandingSatang` worked out in the same query.
- `feeBalances({ studentId })`: all invoices of the student with their sums and current plan, and totals per term, one query.
- `feeOverdue({ studentId, today, graceDays })`: invoices with an outstanding amount past `dueOn + graceDays` (with an approved plan: its due parts not yet
  paid) → `{ invoices, overdueSatang }`, one query.
- `listFeeEntries({ studentId, invoiceId, limit, offset })` (by student and `seq`) / `feeChain({ studentId, fromSeq, limit })` / `feeChainStudents({ afterId, limit })`.
- `recordFeePayment(p)`: one transaction — a known `idemKey` returns it; the invoice must be `issued` and the student's (`ConflictError('invoice')`); the amount
  plus pending payments may not pass the outstanding (`ConflictError('over_outstanding')`); a used `channel` + `reference` → `ConflictError('reference')`;
  with `maxPendingSlips` the student's pending slips must be fewer (`ConflictError('too_many_pending')`) → `{ payment, existing }`.
- `setFeePaymentCase({ id, caseId })` (only while empty).
- `confirmFeePayment({ id, expectedVersion, by, at, lang, number })`: only a `pending` payment at that version, else `ConflictError('version')`; it becomes
  `confirmed`, and its `payment` entry and a receipt with the next number are written in one transaction → `{ payment, receipt, existing }`; a payment
  already `confirmed` comes back with its receipt and `existing: true`.
- `rejectFeePayment({ id, expectedVersion, by, at, reason })` → `{ payment, existing }` (only a `pending` payment at that version, else `ConflictError('version')`; a payment already `rejected` comes back with `existing: true`) /
  `reverseFeePayment({ id, expectedVersion, by, at, reason })` → `{ payment, receipt, existing }` (only a `confirmed` payment at that version, else `ConflictError('version')`; adds a `reversal` entry for its `payment` entry, sets the payment `reversed` and its valid receipt `cancelled`; an already `reversed` payment comes back with `existing: true`) /
  `reissueFeeReceipt({ id, expectedVersion, by, at, reason, lang, number })` → `{ old, receipt, existing }` (only a `valid` receipt at that version, of a `confirmed` payment, else `ConflictError('version')`; the old receipt `cancelled` with `replacedBy`, a new number; a receipt already reissued comes back with its replacement and `existing: true`) /
  `setFeeReceiptDocument({ id, documentId })`.
- `getFeePayment(id)` / `listFeePayments({ studentId, unitIds, invoiceId, status, channel, batchId, caseId, from, to, ids, decidedBefore, decidedSince, slip,
  slipFileId, reference, limit, offset })` / `countFeePayments(filter)`; `getFeeReceipt(id)` / `getFeeReceiptByNumber(number)` / `listFeeReceipts({ studentId,
  unitIds, status, from, to, q, paymentId, invoiceId, limit, offset })` / `countFeeReceipts(filter)`.
- `addFeeBatch(batch, list)` (the same file hash twice → `ConflictError('batch_seen')`) / `getFeeBatch(id)` / `listFeeBatches({ status, limit, offset })` /
  `decideFeeBatch({ id, expectedVersion, approve, by, at, lang, langs, number })` (every row confirmed with its receipt, or all rejected, in one transaction; `langs` is `{ [studentId]: lang }`, a student without one gets `lang`) /
  `setFeeBatchCase({ id, caseId })` / `dropFeeBatch({ id })` (removes a batch that is still pending with every row still pending, so the same file can be sent again when its approval case could not be opened; `false` when anything was decided).
- `applyFeeCredit(c)` (by `idemKey`; applied to the issued `term` invoice of the term up to its outstanding, else `waiting`) / `withdrawFeeCredit({ idemKey, by, at,
  reason })` (an applied credit gets a `reversal` entry; the credit becomes `withdrawn`) / `getFeeCreditByKey(idemKey)` / `listFeeCredits({ studentId, termId, status, invoiceId, limit, offset })`.
- `getFeePlan(id)` / `listFeePlans({ invoiceId, studentId, status, unitIds, caseId, decidedSince, limit, offset })` / `saveFeePlan(plan, { expectedVersion })`
  (one `pending` or `approved` plan per invoice, else `ConflictError('plan_exists')`).
- `getFeeRun(id)` / `listFeeRuns({ termId, status, limit, offset })` / `saveFeeRun(run, { expectedVersion })` (one `queued` or `running` run per term and unit, else `ConflictError('run_active')`) /
  `addFeeRunDiffs(list)` / `listFeeRunDiffs({ runId, studentId, limit, offset })` / `countFeeRunDiffs({ runId })`.
- `feeCounts({ unitIds, termId, today })` → `{ invoices, chargedSatang, paidSatang, creditSatang, outstandingSatang, overdue, pendingPayments }`, one query.
- `feeStudents({ unitIds, q, outstanding, overdueOn, limit, offset })` → `[{ userId, studentId, name, unitId, outstandingSatang, overdue }]` (by student number), one
  query / `countFeeStudents(filter)`.
### Optional: scholarships

Needed only while `scholarships` is on. Postgres tables `scx_scholarship_calls`,
`scx_scholarship_applications`, `scx_scholarship_awards`; the json file keeps the same rows in `scholarshipCalls`, `scholarshipApplications`, `scholarshipAwards`.
Built-in adapters: `scholarships-*.js`. Amounts are integer satang (`BIGINT`, never a float). Statements and review notes arrive sealed and are stored as given.

- `getScholarshipCall(id)` / `listScholarshipCalls({ unitIds, status, q, ids, committeeId, closesBefore, idemKey, code, limit, offset })` (newest first, then id;
  `q` matches code, names and sponsor without regard to case; `committeeId` keeps calls naming that member) / `countScholarshipCalls(filter)` /
  `saveScholarshipCall(c, { expectedVersion })` (0 inserts; another version → `ConflictError('version')`; the same code, case-insensitive → `ConflictError('code')`;
  the same `idemKey` → `ConflictError('idem')`).
- `callsForStudent({ unitIds, admitYear, today, limit, offset })` / `countCallsForStudent(filter)`: `open` calls with `closesOn ≥ today` whose eligibility units
  are empty or hold one of `unitIds` (the student's unit chain) and whose admission years are empty or hold `admitYear`; by `closesOn`, then id; one query.
- `getScholarshipApplication(id)` / `listScholarshipApplications({ callId, callIds, studentId, unitIds, status, caseId, q, ids, idemKey, notReviewedBy, excludeStudentId, limit, offset })`
  (by `submittedAt` descending with unsent ones last, then `createdAt` descending, then id; `q` matches the student number or name; `notReviewedBy` keeps
  applications without a review by that member) / `countScholarshipApplications(filter)` / `saveScholarshipApplication(a, { expectedVersion, today })` (0 inserts,
  and with `today` only while the call is `open` between its dates, else `ConflictError('call_closed')`; an update without `reviews` keeps the stored ones;
  another version → `ConflictError('version')`; a second application of the student for the call that is not `withdrawn` → `ConflictError('applied')`;
  the same `idemKey` → `ConflictError('idem')`, also when both apply; `callId`, `studentId` and the idempotency fields never change).
- `submitScholarshipApplication({ id, expectedVersion, maxOpen, at, unitId, caseId, today })`: one transaction under `pg_advisory_xact_lock(hashtext('sa|' || student_id))`;
  with `today` the call must be `open` between its dates (postgres: `FOR SHARE`; else `ConflictError('call_closed')`);
  the student's other `submitted` applications of calls that are not `cancelled` must be fewer than `maxOpen` (else `ConflictError('too_many')`); sets `submitted`, `submittedAt`, `unitId`, `caseId`.
- `saveScholarshipReview({ id, expectedVersion, review, members })`: replaces the member's own row (`review.by`) in one statement, at most 20 rows by the given current `members` and 100 rows in all (`ConflictError('reviews_full')`);
  the application `version` must match and does **not** change, so the approval case payload stays valid.
- `createScholarshipAward({ award, max })`: one transaction under `pg_advisory_xact_lock(hashtext('sc|' || call_id))`; an `active` award for the application already →
  that award with `existing: true` (ended awards stay and do not count; at most one `active` award per application); the application must be `submitted` (else `ConflictError('version')`); `active` awards of the call must be fewer than `max`
  (else `ConflictError('awards_full')`); inserts the award (`existing: false`) and sets the application `awarded` with `awardId`.
- `getScholarshipAward(id)` / `listScholarshipAwards({ callId, callIds, studentId, unitIds, status, ids, applicationId, creditOpen, payout, excludeStudentId, limit, offset })` (newest first; `unitIds`
  are the call units; `creditOpen` keeps awards with a `creditKey` whose `creditStatus` is not `withdrawn`; `payout` keeps awards of that `payout`. An `active` award with a `creditKey` and `payout: 'outside'`
  is to be deducted from the fees when its call is announced) / `countScholarshipAwards(filter)` / `saveScholarshipAward(a, { expectedVersion })` (writes only the given `payout`, `creditKey`,
  `creditStatus`, `status`, `reason`, `endedBy`, `endedAt`; another version → `ConflictError('version')`).
- `scholarshipCounts({ unitIds, callIds, excludeStudentId })`: one aggregate (`excludeStudentId`, here and in the two lists above, leaves out that student's rows) → `[{ callId, status, count, awards, awardedSatang }]` per call and application status, with the
  call's active awards and their total; by call id, then status.
### Optional: activities

Needed only while `activities` is on. Postgres tables `scx_activities`, `scx_activity_signups`, `scx_activity_checkins`,
`scx_activity_hours`, `scx_activity_claims`; the json file keeps the same rows in `activities`, `activitySignUps`, `activityCheckins`, `activityHours`, `activityClaims`.
Built-in adapters: `activities-*.js`. Dates are `YYYY-MM-DD`, instants ISO 8601 UTC, durations integer minutes. Every list method has a matching `count...` with the same filter; `limit` is capped at 5,000.

- `getActivity(id)` / `getActivityByRef(ref)` / `listActivities({ unitIds, status, category, from, to, q, ids, endedBefore, firstStartsFrom, firstStartsBefore, updatedSince, idemKey, staffId, order, limit, offset })`
  (`from` = last session ends at or after, `to` = first session starts before, `q` = ref or name, ordered by first start) / `countActivities(filter)` /
  `saveActivity(a, { expectedVersion })` (0 inserts; another version `ConflictError('version')`; a taken `ref` `ConflictError('ref')`; a taken `idemKey` `ConflictError('idem')`).
- `activitiesFor({ unitIds, student, userId, from, category, q, limit, offset })` / `countActivitiesFor(filter)`: open activities a person may join (`student` false = audience `all` only;
  an activity with eligible `unitIds` needs one of the person's home-unit ancestors in it), each with `taken` (signed-up count) and `mine` (the person's own sign-up or `null`), one query.
  `takenCounts({ activityIds })` returns a `Map`.
- `signUpActivity({ activityId, userId, capacity, waitlist, at })`: one transaction after `pg_advisory_xact_lock(hashtext('act|' || activity_id))` (json: no `await` between check and write);
  an active row is returned as it is with `existing: true`; fewer signed-up than `capacity` (or no capacity) gives `signed_up`; else with `waitlist` `waitlisted` with position = highest waitlist position + 1;
  else `ConflictError('full')`; the live activity row decides capacity and waitlist, and an activity that is not `open` gives `ConflictError('closed')`. A cancelled row is reused. Rows carry `rank` (1-based place on the waitlist).
- `cancelSignUp({ activityId, userId, expectedVersion, at })`: same lock; another `expectedVersion` gives `ConflictError('version')`; the row becomes `cancelled` (`cancelledBy` `self`), then free places under the activity's live capacity go to the lowest waitlist positions; answers `{ signUp, promoted }` or `null` when
  there was no active row. `promoteWaitlist({ activityId, capacity, at })` fills free places (after a capacity increase); `cancelSignUps({ activityId, at })` cancels every active row (`cancelledBy` `organiser`; `signUpsOf` keeps only the rows with that `cancelledBy` value when given: `self` or `organiser`).
- `getSignUp({ activityId, userId })` / `listSignUps({ activityId, status, q, limit, offset })` (with `checkins` per person, `q` = name or student number) / `countSignUps(filter)` /
  `signUpCounts({ activityId })` / `signUpsOf({ userId, status, activityStatus, from, to, startsAfter, startsBefore, activitySince, promotedSince, cancelledBy, order, limit, offset })` /
  `countSignUpsOf(filter)` (activity filters apply to the activity's last end `from`/`to`, first start `startsAfter`/`startsBefore` and last change `activitySince`).
- `addCheckins(rows)` (at most 500 rows `{ activityId, sessionId, userId, method, by, at }`, existing keys ignored, answers the number of new rows) / `removeCheckin({ activityId, sessionId, userId })` /
  `checkinCounts({ activityId })` / `checkinsOf({ activityId, userId })` / `attendanceOf({ activityId, afterUserId, userId, limit })`: per person the sum of the minutes of the sessions checked in,
  the latest session date and the number of sessions, by user id, one aggregate / `listAttendees({ activityId, q, limit, offset })` / `countAttendees(filter)`.
- `saveActivityHours(rows)` (at most 500; upsert by `idemKey` in one statement; a revoked row is never changed; answers the rows inserted or changed) / `getActivityHours(id)` /
  `getActivityHoursByKey(idemKey)` / `listActivityHours({ userId, status, termId, category, activityId, claimId, activityIds, claimIds, since, limit, offset })` (newest `on` first) / `countActivityHours(filter)` /
  `hoursTotals({ userId })` (`{ minutes, byCategory, byTerm }`, counted rows only, term `''` when unknown) / `hoursMinutes({ userIds })` (at most 500, a `Map`) /
  `revokeActivityHours({ id, expectedVersion, by, at, reason })` (another version or not counted: `ConflictError('version')`).
- `getActivityClaim(id)` / `listActivityClaims({ userId, excludeUserId, unitIds, status, caseId, decidedSince, idemKey, ids, limit, offset })` (newest first) / `countActivityClaims(filter)` /
  `saveActivityClaim(c, { expectedVersion })` (`ConflictError('idem')` for a taken `idemKey`, `ConflictError('file_used')` when a pending or approved claim of the same person already holds one of the files) / `claimFileUse({ fileId, exceptId })` (true while a pending or approved claim holds the file).
- `activityCounts({ unitIds, from, to })`: `[{ unitId, category, activities, signUps, attended, minutes }]` for activities that are not drafts, one aggregate.
### Optional: internships

Needed only while `internships` is on. Postgres tables `scx_intern_companies`,
`scx_intern_placements`, `scx_internships`, `scx_intern_logs`; the json file keeps the same rows in `internCompanies`, `internPlacements`, `internships`,
`internLogs`. Built-in adapters: `internships-*.js`. Every save takes `{ expectedVersion }` (0 inserts; another version → `ConflictError('version')`);
an `idemKey` already used by another row → `ConflictError('idem')`. A placement's `taken` is the number of its `approved` or `done` internships.

- `getInternCompany(id)` / `listInternCompanies({ status, country, q, ids, idemKey, registrationNo, limit, offset })` (by English name, case-insensitive, then
  id; `q` matches the names, registration number and city; `registrationNo` is an exact, case-insensitive match) / `countInternCompanies(filter)` /
  `saveInternCompany(c, { expectedVersion })` (two companies that are not `proposed` with the same country and registration number, case-insensitive,
  non-empty → `ConflictError('registration')`; a `proposed` company does not reserve its number, so it may keep one that another company has).
- `getInternPlacement(id)` / `listInternPlacements({ unitIds, termId, status, companyId, q, ids, idemKey, applyToBefore, limit, offset })` (newest first, with
  `taken`) / `countInternPlacements(filter)` / `saveInternPlacement(p, { expectedVersion })` (an update with fewer `seats` than `taken` →
  `ConflictError('seats_taken')`; postgres counts after `pg_advisory_xact_lock(hashtext('ipl|' || id))` in the same transaction).
- `placementsFor({ unitIds, today, termId, q, limit, offset })` / `countPlacementsFor(filter)`: `open` placements of an `active` company with `applyFrom ≤ today ≤ applyTo`
  whose `unitIds` is empty or shares a unit with `unitIds` (the student's unit and its ancestors), by `applyTo` then id, with `taken`, one query.
- `getInternship(id)` / `getInternshipByLink(hash)` / `listInternships({ unitIds, studentId, exceptStudentId, supervisorId, placementId, companyId, termId, status, result
  ('pass' | 'fail' | 'none'), noSupervisor, q, ids, idemKey, decidedSince, supervisorSince, resultSince, mentorSince, limit, offset })` (newest first; `q`
  matches the role and the student's name or number) / `countInternships(filter)` / `saveInternship(i, { expectedVersion })` (a second `pending`, `returned`
  or `approved` internship of the same student and term → `ConflictError('already_placed')`; a link hash in use → `ConflictError('link')`).
- `approveInternship({ id, expectedVersion, at, criteria })`: one transaction, after `pg_advisory_xact_lock(hashtext('ipl|' || placement_id))` when placed;
  already `approved` → `{ internship, existing: true }`; not `pending` at that version → `ConflictError('version')`; `taken ≥ seats` →
  `ConflictError('seats_full')`; a `proposed` company whose non-empty registration number a company that is not `proposed` holds in the same country → `ConflictError('registration')`; an `inactive` company → `ConflictError('company_inactive')`; else `approved`
  with the criteria snapshot and `decidedAt`, a `proposed` company becomes `active` →
  `{ internship, existing: false }`. Json: no `await` between the count and the write.
- `submitMentorEvaluation({ hash, at, evaluation })`: one statement — the row whose `linkHash` matches, `linkExpiresAt > at`, no `mentorEval`, status
  `approved` stores the evaluation and clears the hash and expiry; otherwise `ConflictError('link_used')`.
- `getInternLog(internshipId, week)` / `listInternLogs({ internshipId, internshipIds, status, reviewedSince, limit, offset })` (by internship, then week) /
  `countInternLogs(filter)` / `saveInternLog(l, { expectedVersion })` (key internship and week).
- `logCounts({ internshipIds })` → `[{ internshipId, submitted, reviewed, hours }]` (hours of non-draft logs), one aggregate.
- `internshipCounts({ unitIds, termId })` → `[{ unitId, status, result, count }]` without drafts, one aggregate.

### Optional: data access log

Needed only while `accessLog` is on. Postgres table `scx_data_access`; the json file keeps the same rows in
`dataAccess`. Built-in adapters: `access-log-*.js`. Rows are **append only**: there is no update method, and only the retention task deletes old rows.
A row is `{ id ('da_' + uuid), subjectId, viewerId|null, viewerKind 'user'|'apikey'|'system', viewerRef|null, what, ref (an id, ≤ 80), unitId|null, at }`.
Instants are ISO 8601 UTC; `from` is inclusive and `to` exclusive. `limit` is capped at 5,000.

- `addDataAccess(rows)`: at most 500 rows in one insert; a repeated id is skipped; returns how many were written.
- `listDataAccess({ subjectId, viewerId, what, unitIds, from, to, limit, offset })` (newest first, then id in byte order) / `countDataAccess(filter)`: one query each;
  `unitIds` keeps rows whose `unitId` is in the list (a row without a unit is left out).
- `listPersonalViews({ subjectId, from, to, sources, accessWhats, limit, offset })` / `countPersonalViews(filter)`: the subject's grade views (`grades.<what>`),
  record views (`records.<what>`) and data access rows in one list, newest first, as `{ at, source 'grades'|'records'|'access', what, viewerId, viewerKind, viewerRef }`;
  the subject's own reads are left out; `sources` limits the three parts, `accessWhats` the kinds of the access rows. Postgres: one `UNION ALL` query.
- `dataAccessHeavy({ from, to, unitIds, minSubjects, limit })`: viewers who opened at least `minSubjects` different people between `from` and `to`, as
  `[{ viewerId, viewerKind, viewerRef, subjects, reads }]`, most people first, one aggregate.
### Optional: targeted announcements

Needed only while `announcements` is on. Targeted announcements (audiences, acknowledgements, the Announcements tab) and the public news page `/news`
need **every** method of this section: the server offers them only when
the adapter has all thirteen of `getAnnouncement`, `saveAnnouncement`, `listAnnouncementsFor`, `countAnnouncementsFor`, `listSentAnnouncements`,
`countSentAnnouncements`, `announcementAudience`, `countAnnouncementAudience`, `addAnnouncementPeople`, `markAnnouncement`, `listAnnouncementPeople`,
`countAnnouncementPeople` and `unackedFor` (`DB_METHODS` in `server/lib/announcements/index.js`). An adapter with only the base announcement methods keeps
working with its plain list of announcements, and `/news` is not offered. Postgres: `scx_announcements` gains columns (`ADD COLUMN IF NOT
EXISTS`) and the table `scx_announcement_people` (key announcement and person); the json file keeps the extra fields on `announcements` and the rows in
`announcementPeople`. Built-in adapters: `announcements-*.js`. Rows saved without these fields read as `audience { kind: 'everyone' }`, `status 'published'`,
`fanout 'none'`, `requireAck false`, `publicPage false`, no unit (the caller treats it as the root), no expiry, `version 1`.
**Announcement** `{ id, title { en, th }, body { en, th }, important, publishedAt, unitId, audience { kind 'everyone'|'groups', roles, unitIds, admitYears, sectionIds, curriculumIds },
requireAck, ackBy, expiresOn, status 'published'|'withdrawn', fanout 'none'|'pending'|'done', fanoutAfter, audienceCount, createdBy, editedAt, withdrawnBy,
withdrawnAt, idemKey, idemHash, version, publicPage }` (`publicPage` true: also on the public news page). **Visible to a person**: published, `fanout` not `pending`, not expired on `today`, and either `everyone` without
acknowledgement or a person row with `recipient` true.

- The three base methods behave differently once this section is in place. Without it: `listAnnouncements({ limit })` returns the newest `limit`
  announcements as stored, `updateAnnouncement(id, patch)` changes the given fields, `deleteAnnouncement(id)` deletes the row, and the public news
  page is off. With it: `listAnnouncements({ limit, publicOnly, today })` returns only visible `everyone` announcements (what the translator and the
  integrations API read), not expired on `today` (the institution's day, `YYYY-MM-DD`; UTC when not given), and with `publicOnly` only those with
  `publicPage` (what the public news page reads); `updateAnnouncement(id, patch)` changes only title, body and `important` and raises `version`;
  `deleteAnnouncement(id)` deletes only an announcement without person rows (else `false`). The server passes `publicOnly` only to an adapter that has this section.
- `getAnnouncement(id)` / `saveAnnouncement(a, { expectedVersion })` (0 inserts, a used id → `ConflictError('id')`, a used `idemKey` → `ConflictError('idem')`;
  another version → `ConflictError('version')`).
- `listAnnouncementsFor({ userId, today, unacked, limit, offset })` / `countAnnouncementsFor(filter)`: the announcements visible to the person, newest first, each
  with `readAt`, `ackAt`, `recipient`; `unacked` keeps required acknowledgements the person has not given. One query. `unackedFor({ userId, today })`: the
  newest three of those.
- `listSentAnnouncements({ unitIds, rootId, own, createdBy, status, q, fanout, since, ackOverdueOn, ids, limit, offset })` / `countSentAnnouncements(filter)`:
  newest first with `readCount` and `ackCount` from one aggregate; `unitIds` matches the announcement's unit (rows without a unit count as `rootId`), or the
  poster when `own` is given; `ackOverdueOn` keeps published required acknowledgements whose `ackBy` is before that date; `q` searches the title.
- `announcementAudience({ audience, afterId, limit })` (≤ 2,000, by id in byte order after `afterId`) / `countAnnouncementAudience({ audience })`: active
  accounts matching the audience — `everyone` = every active account; else OR inside a list, AND across lists: `roles` through the role assignments (or the
  legacy role of an account without assignments and unit), `unitIds` = the account's unit (the caller passes the lists already expanded to their subtrees),
  `admitYears` = the record's `admission.year`, `sectionIds` = enrolled or audit students and the section's teachers, `curriculumIds` = the record's
  `curriculumId`. One query.
- `addAnnouncementPeople(id, userIds)` (≤ 2,000) adds recipient rows, existing rows kept (`ON CONFLICT DO NOTHING`) → number added.
- `markAnnouncement({ id, userId, read, ack, at })`: `read` records `readAt` once (a row with `recipient` false is made for an `everyone` reader); `ack` only on a
  recipient row of a `requireAck` announcement (else `ConflictError('not_recipient')`) records `ackAt` (and `readAt` when empty) once; the first time wins and
  repeats return the row `{ announcementId, userId, recipient, readAt, ackAt }`.
- `listAnnouncementPeople({ id, state 'unread'|'read'|'unacked'|'acked', q, limit, offset })` / `countAnnouncementPeople(filter)`: person rows joined with the
  account (`name`, `studentId`, `unitId`), by name; `q` searches name and account number. One query.
### Optional: calendar links

Needed only while `calendarFeeds` is on. Postgres table `scx_calendar_feeds`; the json file keeps the same rows in
`calendarFeeds`. Built-in adapters: `calendar-*.js`. The token itself is never stored: only its `sha256` hex (`tokenHash`, unique) and its last four characters (`tokenHint`).
CalendarFeed: `id ('cf_' + uuid), userId, name, sources [], lang, tokenHash, tokenHint, status ('active' | 'revoked'), revokedReason ('owner' | 'rotated' | 'account' | 'admin' | 'idle' | null),
createdAt, lastFetchedAt, fetches, revokedAt, version`.

- `getCalendarFeed(id)` / `findCalendarFeedByHash(hash)` (by the unique hash) / `listCalendarFeeds({ userId, status, revokedSince, limit, offset })` (newest `createdAt` first, then id in binary order, descending) /
  `countCalendarFeeds(filter)`.
- `saveCalendarFeed(f, { expectedVersion })`: 0 inserts (an existing id gives `ConflictError('version')`); otherwise the stored version must match, else `ConflictError('version')`; a hash another row holds gives
  `ConflictError('token')`. Every save adds 1 to `version`; `createdAt` never changes.
- `touchCalendarFeed({ id, at })`: sets `lastFetchedAt = at` and adds 1 to `fetches` only for an active row whose `lastFetchedAt` is empty or at least 15 minutes older than `at`; answers whether it wrote. `version` stays.
- `revokeCalendarFeeds({ userId, all, reason, at })`: every active row of the person (or of everyone with `all: true`) becomes `revoked` with the reason and `revokedAt = at`, `version` + 1, in one statement;
  answers the count. Without `userId` or `all` it throws.
- `calendarInvigilatedSlots({ userId, from, to, limit })`: read-only over the exam slots (see ExamSlot under exam timetable): slots with a `published` snapshot that are not `cancelled`, whose snapshot `invigilatorIds` holds the person and whose snapshot `date` is
  between the dates `from` and `to` (inclusive; either may be left out), by snapshot `date`, `start` and slot id; `limit` default 500 → `[{ id, sectionId, kind, cancel, published }]` (`cancel` true: a cancellation waiting to be published; `published`: the snapshot). Without `userId` it returns `[]`. One query.

### Optional: notifications on a phone

Needed only for the switch "Notifications on this phone" in the mobile app; without these methods the switch is not shown. PostgreSQL table `scx_notice_keys`,
json `noticeKeys`. Built-in adapters: `notice-keys-*.js`. The key itself is never stored, only its `sha256` hex.
NoticeKey: `{ id ('dn_' + uuid), userId, sessionId (the short id of the sign-in it belongs to), tokenHash (unique), device, lang, createdAt, lastUsedAt }`.

- `addNoticeKey(key, { max })` → the row. A hash or id that exists gives `ConflictError('token')`. The person's oldest other rows beyond `max` (default 10) are removed.
- `getNoticeKey(id)` / `findNoticeKeyByHash(hash)` → the row or `null`; `listNoticeKeys(userId)` → newest first.
- `moveNoticeKey({ id, userId, sessionId })` → `true` when this person has the row; it now belongs to that sign-in.
- `touchNoticeKey({ id, at })` → sets `lastUsedAt` only when it is empty or at least 10 minutes older than `at`; answers whether it wrote.
- `deleteNoticeKeys({ id, userId, sessionId, unusedBefore })` → how many rows were removed: those that match all the given conditions (`unusedBefore` compares
  `lastUsedAt`, or `createdAt` for a key that was never used). Without `id`, `userId` or `unusedBefore` it throws.

### Optional: data quality

Needed only while `dataQuality` is on. Postgres table `scx_quality_ignores`; the json file keeps the
same rows in `qualityIgnores`. Built-in adapters: `quality-*.js`. Every check method only reads the other systems' tables (users, roles, org units, terms,
calendar dates, courses, curricula, sections, enrolments, exam slots, grade sheets, fee items); nothing here writes them.

- `qualityCount(check, filter)` → number, one aggregate; `qualityList(check, filter)` → `{ items: [{ ref, label, unitId, detail: [codes], ignore }], total }`,
  one query (ordered by `ref` in byte order, `total` from the same query; only an offset past the end asks again for the count). `check` is one of
  `students_no_advisor`, `students_advisor_unconfirmed`, `sections_no_teacher`, `terms_no_dates`, `terms_no_events`, `courses_no_english`, `curricula_no_courses`,
  `accounts_no_unit`, `org_units_no_code`, `exam_slots_no_room`, `grades_missing`, `fee_items_unpriced` (another → `ConflictError('check')`). `filter`:
  `rootId` (rows without a unit count as the root), `unitIds` (null = all), `refs`, `today` (`YYYY-MM-DD`), `termIds` (the current and next term),
  `ignored` (`false` default: leaves out refs with an ignore whose `until` ≥ `today`; `true`: only those; `'all'`), `limit` (≤ 5,000, default 50), `offset`.
  `ignore` is `{ id, reason, until, version }` or null. Students = active accounts holding the `student` role (or, without role rows and unit, the
  `student` account role).
- `qualityTwoStepUsers({ roleIds })`: active accounts with two-step sign-in off that hold one of the roles (role rows, or the account role when there are
  none), with their role rows, by id, ≤ 50,000; one query. The caller keeps those `access.twoFactorRequired` names. This fallback is deliberately wider than
  the student rule of the other checks: the account `role` counts even for a person with a home unit, so the report errs towards listing an account.
- `getQualityIgnore(id)` / `findQualityIgnore(check, ref)` / `listQualityIgnores({ check, refs, activeOn, limit })` (by check, then ref; `activeOn` keeps
  `until` ≥ that day) / `saveQualityIgnore(row, { expectedVersion })` (`{ id ('qi_' + uuid), check, ref, reason 'intended'|'external'|'later', until,
  unitId, by, at }`; 0 inserts, another row with the same check and ref → `ConflictError('exists')`; otherwise the stored version of the same check and
  ref must match → else `ConflictError('version')`) / `deleteQualityIgnore(id, { expectedVersion })` (`false` when there is none; another version →
  `ConflictError('version')`).
### Optional: system health

Read-only; used by `/system-health` (`server/lib/health`) and `GET /api/health/live`. An adapter without them shows the database as "unknown"
and the live answer stays `{ ok: true }`.

- `ping()` → `{ pool }`: the cheapest round trip (postgres `SELECT 1`, json a read of the loaded data); throws when the database cannot answer.
  `pool` is `{ total, idle, waiting }` of the connection pool (postgres) or `null`.
- `schemaState()` → `{ auto, ok }`: whether the schema file was run at start (`auto`, false with `SCX_DB_AUTO_UPGRADE=0`) and whether it went through
  (`ok`: `true`, `false`, or `null` when not run). `ok: false` shows the database as failing on `/system-health` (`schema_upgrade_failed`); the
  live answer is not changed. The admissions adapter has the same method (`admissions_schema_upgrade_failed`).
- `storageSize()` → bytes or `null`: postgres `pg_database_size(current_database())`, json the size of the database file.
- `healthLastSignIn({ method })` → ISO instant or `null`: the newest successful sign-in with that method (`'sso'`) in the last 400 days, one query
  (postgres uses the `scx_sign_ins (at)` index newest first).
### Optional: metrics

Read-only aggregates for the executive dashboard (`execDashboard`) and the statistics export, plus daily snapshots. Without these methods the dashboard stays off.

- `metricRows(key, q)` → `[{ <dims>, value, of? }]`, or `null` for an unknown key: **one aggregate query** (never a row per person) over the other systems'
  tables, read only. `q = { by, fixed, unitIds, buckets, selected, termId, year, today, nowIso, currentYear, after, limit }`: groups by `by` then `fixed`; `unitIds`
  (null = everything, rows without a unit included) limits rows by their unit; the `unit` dimension is the row's bucket from `buckets` (`[[unitId, bucketId]]`)
  or else `selected`; `termId` filters metrics that have a term unless `term` is grouped; `year` filters the admission year; sorted by the dimensions in
  order (text in code-point order, numbers numerically, empty values last); at most 500 rows, or `q.limit` rows when given (an integer, at most 20,000; used for the institution-wide
  suppression pattern); with no dimension exactly one row (`value` 0 when nothing
  matches). Sources: `students.active` (active student accounts; curriculum, admitYear, status from the record), `students.new` (the same, with an admission
  year), `students.graduated` (approved graduation applications; term), `students.retention` (students with an admission year and a record status, inactive
  accounts too, once per `after` year with `admitYear + after ≤ currentYear`; `value` = studying, on leave, suspended or graduated, `of` = all),
  `grades.distribution` (current published grades; term, letter; unit = the grade's unit), `standing.status` (published standing; term, status),
  `workflow.pending` (pending cases; type, age `0-2`, `3-6`, `7-13`, `14+` days since created, at `nowIso`), `requests.byStatus` (status; unit = the
  requester's unit), `registration.requests` (all but drafts; term, status), `attendance.atRisk` (distinct students with a warning; term, level),
  `fees.totals` (invoices; term, measure `charged`, `paid`, `credited`, `outstanding` in satang and `overdue` = issued invoices with an amount outstanding
  due before `today`), `scholarships.awards` (active awards; callStatus, measure `awards` and `satang`; unit = the call's unit), `issues.open` (new, assigned,
  in progress or waiting; category, overdue `yes`/`no` at `nowIso`).
- `saveMetricSnapshot({ metric, unitId, termId, byKey, day, rows, computedAt })`: upsert on (metric, unitId, termId or empty, byKey, day); `rows` (≤ 500) are
  the raw counts as computed. PostgreSQL table `scx_metric_snapshots`, json `metricSnapshots`.
- `listMetricSnapshots({ metric, unitId, termId, byKey, from, to, limit })`: newest day first (≤ 400, default 60); `termId` null matches snapshots without a term.
### Optional: privacy

Needed only while `privacy` is on. Postgres tables `scx_privacy_notices`, `scx_privacy_acks`,
`scx_consent_purposes`, `scx_consents`, `scx_privacy_requests`; the json file keeps the same rows in `privacyNotices`, `privacyAcks`, `consentPurposes`,
`consents`, `privacyRequests`. Built-in adapters: `privacy-*.js`. Instants are ISO 8601 UTC, `dueOn` is `YYYY-MM-DD`; `limit` is capped at 5,000.
**PrivacyNotice** `{ id ('pn_' + uuid), kind 'privacy'|'terms'|'cookies', audience 'everyone'|'students'|'staff', number|null, title {en,th}, blocks [{ kind, text {en,th} }],
status 'draft'|'published'|'retired', template|null, publishedAt, publishedBy, createdBy, createdAt, updatedAt, version }`; a stored notice without `kind` is read as
`'privacy'`; `template` names the built-in template a system draft was made from (`server/lib/legal`), else `null`. **PrivacyAck** `{ noticeId, userId, at }` (key notice and person).
**ConsentPurpose** `{ key, source, feature, name {en,th}, description {en,th}, audience, textVersion, status 'active'|'retired', createdBy, updatedAt, version }`.
**Consent** `{ id ('cn_' + uuid), userId, purposeKey, textVersion, given, at }`, **append only** (no update or delete method). **PrivacyRequest** `{ id ('pr_' + uuid),
ref ('PR-' + 8 Crockford base32), userId, kind, sealed, status 'open'|'in_progress'|'answered'|'refused'|'withdrawn', dueOn, answerSealed, refusedReason|null, handledBy,
idemKey, idemHash, createdAt, updatedAt, closedAt, version }`; `sealed` and `answerSealed` are sealed with the records key by the caller.

- `getPrivacyNotice(id)` / `listPrivacyNotices({ kind, audience, status, limit, offset })` (newest change first; no `kind` = every kind) / `countPrivacyNotices(filter)`.
- `savePrivacyNotice(n, { expectedVersion })`: 0 inserts (no `kind` = `'privacy'`); another version, or a published or retired notice saved back as a draft → `ConflictError('version')`.
- `publishPrivacyNotice({ id, expectedVersion, by, at })`: only a draft at that version (else `ConflictError('version')`); in one transaction retires the published
  notice of the same kind and audience and gives this one `number` = the highest number of that kind and audience + 1, so there is at most one published notice
  per kind and audience.
- `savePrivacyAck({ noticeId, userId, at })` → the stored row; the first acknowledgement wins (a repeat returns it unchanged). `getPrivacyAck({ noticeId, userId })` → the row or `null`; `listPrivacyAcks({ userId, noticeId, limit, offset })` (both filters optional; newest `at` first, then `noticeId` descending; `limit` default 50);
  `countPrivacyAcks({ userId, noticeId })` (same filters); `noticeAckCounts({ noticeId })` → `{ acked }`.
- `unackedNotice({ userId, audiences })` → the newest published privacy notice (kind `'privacy'`) of those audiences the person has not acknowledged, or `null`; one query.
- `getConsentPurpose(key)` / `listConsentPurposes({ status, audience, limit, offset })` (by key) / `countConsentPurposes(filter)` /
  `saveConsentPurpose(p, { expectedVersion })` (0 inserts, a used key → `ConflictError('key')`, another version → `ConflictError('version')`).
- `addConsent(row)` / `listConsents({ userId, purposeKey, limit, offset })` (newest first) / `countConsents(filter)`.
- History lists that are newest first (`listSubmissionEvents`, `listAttendanceChanges`, `listGradeAudit`, `listEnrolmentHistory`, `listRecordHistory`, `listConsents`, `listAdmissionsAudit`) put rows with the same time newest written first. json keeps the order rows were added; PostgreSQL keeps it in a `seq` column filled from a sequence.
- `currentConsents({ userId })`: the latest row per purpose (newest `at`, then the row written last), one query. A consent **counts as given** only when the latest row is `given`
  and its `textVersion` equals the purpose's current `textVersion` (a changed text needs a new consent).
- `consentCounts({ purposeKeys })` → `[{ purposeKey, given, notGiven }]` in the order asked, one aggregate over the latest rows.
- `listConsentHolders({ purposeKey, limit, offset })` → `[{ userId, name, studentId, unitId, at, textVersion }]`, people whose consent counts as given, by name then
  id, one query; `countConsentHolders({ purposeKey })`.
- `getPrivacyRequest(id)` / `findPrivacyRequestByIdem({ userId, idemKey })` / `listPrivacyRequests({ userId, status, kind, open, dueBefore, closedSince, ids, sort
  'newest'|'due', limit, offset })` / `countPrivacyRequests(filter)`; `open` true = `open` or `in_progress`.
- `savePrivacyRequest(r, { expectedVersion })`: 0 inserts; a used `ref` → `ConflictError('ref')`, a second open request of the same person and kind →
  `ConflictError('open')`, a used `idemKey` of the same person → `ConflictError('idem')`, another version → `ConflictError('version')`.
- `countPrivacyRequestsBefore({ before })` / `anonymisePrivacyRequestsBefore({ before, limit })` (retention kind `privacyRequestsClosed`): requests `answered`,
  `refused` or `withdrawn` with `closedAt` before `before` that still hold a sealed text or answer get `sealed` and `answerSealed` set to `''` and version + 1, at most
  `limit` per call (oldest `closedAt` first); the row, status and dates are kept; a request already cleared is not counted again; returns the number changed.

### Optional: retention

Retention rules and the record of daily clean-up runs (`retention`). Without the first six methods the system stays off; without a kind's own retention methods (two for most kinds, three for `issuePhotos`) that kind is absent.

- `getRetentionRule(key)` → rule or `null` (null = the kind is off with its default period); `listRetentionRules()` sorted by key.
- `saveRetentionRule(rule, { expectedVersion })`: rule `{ key, days, status 'off'|'proposed'|'active'|'held', proposedDays|null, effectiveOn|null (YYYY-MM-DD), caseId|null, heldReason|null, updatedBy, updatedAt }`;
  `expectedVersion` 0 inserts (an existing key throws `ConflictError('version')`), otherwise the stored version must match; the version goes up by one. PostgreSQL `scx_retention_rules` (key PK), json `retentionRules`.
- `addRetentionRun({ id?, key, before, removed, ok, error, at })` (`id` defaults to `rr_<uuid>`); `listRetentionRuns({ key, keys, ok, since, limit, offset })` newest first (limit ≤ 200, default 50);
  `countRetentionRuns({ key, keys, ok, since })`. PostgreSQL `scx_retention_runs` (index key, at), json `retentionRuns`. Runs hold counts and codes only.
- Per kind, one count and one change method (three for `issuePhotos`) in the adapter that owns the data. Each change call touches at most `limit` rows in one statement and only rows older than the
  cut-off: `before` is an ISO instant (local midnight), `day` the same local date as `YYYY-MM-DD`; nothing else is ever touched. A method listed below without a signature takes `{ before }` to count and `{ before, limit }` to change; the caller may also pass `day`, so ignore what a method does not need.
  `countSignInsBefore({ before })` / `purgeSignInsBefore({ before, limit })` (sign-ins; `deleteSignInsBefore(iso)` stays for the fixed 180-day prune),
  `countGradeViewsBefore` / `deleteGradeViewsBefore`, `countRecordViewsBefore` / `deleteRecordViewsBefore`, `countDataAccessBefore` / `deleteDataAccessBefore`,
  `countClassListViewsBefore` / `deleteClassListViewsBefore`, `countAssistViewsBefore` / `deleteAssistViewsBefore`, `countIntegrityViewsBefore` / `deleteIntegrityViewsBefore` (by `at < before`),
  `countAnnouncementPeopleBefore({ before, day })` / `deleteAnnouncementPeopleBefore({ before, day, limit })` (read and acknowledgement rows of announcements withdrawn before `before` or expired before `day`),
  `countMetricSnapshotsBefore({ day })` / `deleteMetricSnapshotsBefore({ day, limit })` (snapshot `day < day`),
  `countRevokedCalendarFeedsBefore` / `deleteRevokedCalendarFeedsBefore` (stopped links with `revokedAt < before`),
  `countFeedbackNamedBefore({ day })` / `anonymiseFeedbackBefore({ day, limit })` (named feedback, `anonymous` false, whose `senderId` is still set, with status `closed` and `closedOn` before `day`: `senderId` set to null, version + 1, text kept; anonymous feedback untouched; a row already cleared is not counted or changed again because its `senderId` is null, while `anonymous` stays false),
  `countMessageSendersBefore({ before })` / `anonymiseMessageSendersBefore({ before, limit })` (kind `siteMessages`, described under Messages from the public contact pages),
  `countIssuePhotosClosedBefore({ before })` / `issuePhotosClosedBefore({ before, limit })` → `[{ issueId, files: [{ owner, id }] }]` / `clearIssuePhotos({ issueIds, before })`
  (problem reports closed or rejected before `before`; the files are removed first, then the photo lists of the report and its events are emptied; the report stays).
  Kinds of other systems add theirs in their own adapters: `countApiCallsBefore` / `deleteApiCallsBefore` and `countWebhookDeliveriesBefore` / `deleteWebhookDeliveriesBefore` (integrations),
  `countPrivacyRequestsBefore({ before })` / `anonymisePrivacyRequestsBefore({ before, limit })` (privacy: sealed texts of closed requests removed, row and dates kept; see Optional: privacy).
- Never touched by retention: the audit log, grades and grade history, issued documents, money records, student records and their history, workflow cases, consents and notice
  acknowledgements, anonymous feedback, backups and accounts.

### Optional: data export

"Download my data" (`dataExport`). Without these methods the system stays off. PostgreSQL table `scx_data_exports`, json `dataExports`.

**DataExport** `{ id ('dx_' + uuid), userId, preparedBy (privacy office user id) | null, status 'queued'|'building'|'ready'|'failed'|'expired', sections [keys],
fileId ('dxf_' + 32 hex) | null, size (bytes of the ZIP), sha256 (hex of the ZIP) | null, error (code) | null, idemKey | null, createdAt, updatedAt, readyAt, expiresAt
(readyAt + 7 days), downloads (0–3), version }`. At most one row per user in `queued`, `building` or `ready` (unique partial index `scx_data_exports_active_idx`).
The file itself lives outside the database, sealed with the files key under `<private>/step10/exports/<userId>/`
(`<private>` is the private folder; `step10` is a fixed folder name, set in `server/lib/data-export/files.js`).

- `getDataExport(id)` → row or `null`.
- `latestDataExport({ userId })` → the user's newest row by `createdAt` (any status) or `null` (the daily limit and the page read it).
- `listDataExports({ userId, statuses, expiresBefore, updatedBefore, limit, offset })` → oldest `createdAt` first, `limit` ≤ 200 (default 50); `expiresBefore` and
  `updatedBefore` are ISO instants (strictly before).
- `countDataExports({ userId, statuses, expiresBefore, updatedBefore })` → number, one query.
- `saveDataExport(row, { expectedVersion })`: `expectedVersion` 0 inserts (`createdAt` kept when given), otherwise updates only when the stored version matches and the
  user id is the same; bumps `version` and `updatedAt`. Throws `ConflictError('export_active')` when the row would be a second open copy of the same user, and
  `ConflictError('version')` on a version mismatch or a duplicate id.
- `claimDataExport()` → atomically moves the oldest `queued` row to `building` (bumping its version) and returns it, or `null` (PostgreSQL `FOR UPDATE SKIP LOCKED`).
- `takeDataExportDownload({ id, userId, at })` → atomically adds one download to a `ready` row of that user with fewer than 3 downloads and `expiresAt` after `at`, and
  returns the updated row, otherwise `null`.

### Optional: statistics export

Templates and the record of files made by the statistics export (`statsExport`). Without these eight methods the system stays off. The cells themselves come only from
`metricRows` (the metrics section above); no other table is read and no file is kept.

- `getStatsTemplate(id)` / `getStatsTemplateByCode(code)` → template or `null`. A template is `{ id ('st_<uuid>'), code (^[A-Z0-9][A-Z0-9._-]{1,29}$, unique), name { en, th },
  agency (text), description { en, th }, rows { by 'unit'|'curriculum'|'admitYear'|'none', unitKind 'campus'|'faculty'|'department'|'program'|null }, columns [{ key, header { en, th },
  metric, filter { <dimension>: value }, value 'value'|'of'|'percent' }] (1–60), params ['term'|'year'], headerLang (a language code, or 'user' for the language of whoever exports), format 'csv'|'xlsx', status 'active'|'retired', version,
  createdBy, updatedAt }`. Templates are data only: the adapter stores what it is given (checked by `server/lib/stats/templates.js`).
- `listStatsTemplates({ status, limit, offset })` sorted by code (code-point order; limit ≤ 200, default 50); `countStatsTemplates({ status })`.
- `saveStatsTemplate(template, { expectedVersion })`: `expectedVersion` 0 inserts (an id that exists throws `ConflictError('version')`), otherwise the stored version must match and
  goes up by one; a code used by another template throws `ConflictError('code')`; `createdBy` never changes after the insert. PostgreSQL `scx_stats_templates` (`rows` is stored
  in the column `row_rule`; unique `code`), json `statsTemplates`.
- `addStatsRun({ id?, templateId, templateVersion, unitId, params { termId, year }, rows, cells, sha256, by, at })` (`id` defaults to `sr_<uuid>`; counts and the file's sha256 only);
  `listStatsRuns({ unitIds, by, templateId, since, limit, offset })` newest first (limit ≤ 200, default 50; `unitIds` an array limits the units, absent = all);
  `countStatsRuns({ unitIds, by, templateId, since })`. PostgreSQL `scx_stats_runs` (`row_count`, `cell_count`, `by_user`; indexes (unit_id, at), (by_user, at), (at)), json `statsRuns`.

### Optional: integrations

API keys, their call log, webhooks and webhook deliveries (`integrations`). Without these twenty-five methods the system stays off. No key text is ever stored: only the
sha256 hex of the whole key. A webhook's signing secret is stored only sealed by the vault (`files` key).

- `getApiKey(id)` / `getApiKeyByPrefix(prefix)` → key or `null`. A key is `{ id ('ak_<uuid>'), name, note, prefix (8 characters, unique), secretHash (sha256 hex), scopes [text],
  unitId (null = whole organisation), allowFrom [address or CIDR], ratePerMinute (1–600), expiresOn (YYYY-MM-DD), status 'pending'|'active'|'revoked'|'expired', caseId, revealUntil,
  createdBy, approvedBy, createdAt, lastUsedAt, version }`.
- `listApiKeys({ statuses, limit, offset })` newest first (limit ≤ 200, default 50); `countApiKeys({ statuses })`.
- `saveApiKey(key, { expectedVersion })`: `expectedVersion` 0 inserts (an id that exists throws `ConflictError('version')`), otherwise the stored version must match and goes up by
  one; a prefix used by another key throws `ConflictError('prefix')`; `createdBy`, `createdAt` and `lastUsedAt` never change here. `touchApiKey(id, at)` sets only `lastUsedAt`
  (no version change) and returns whether the key exists. PostgreSQL `scx_api_keys` (unique `prefix`), json `apiKeys`.
- `addApiCall({ id?, keyId, method, route, status, ms, ip, rows, at })` (`id` defaults to `ac_<uuid>`; `route` is the route pattern, never the address with its values);
  `listApiCalls({ keyId, from, to, limit, offset })` newest first; `countApiCalls({ keyId, from, to })`; `apiCallStats({ keyId, from, to })` → up to 100 `{ route, status, n }`, most
  first. `from` is inclusive and `to` exclusive (ISO times). `countApiCallsBefore({ before })` / `deleteApiCallsBefore({ before, limit })` (oldest first, returns the number removed)
  serve the retention rule `apiCalls`. PostgreSQL `scx_api_calls` (indexes (key_id, at), (at)), json `apiCalls`.
- `getWebhook(id)` → webhook or `null`: `{ id ('wh_<uuid>'), name, url, events [name], secretSealed, status 'active'|'paused'|'disabled', failures, createdBy, createdAt, updatedAt,
  disabledAt, version }`. `listWebhooks({ statuses })` oldest first (at most 100); `countWebhooks({ statuses })`. `saveWebhook(webhook, { expectedVersion })` works like `saveApiKey`
  (no unique fields besides the id). PostgreSQL `scx_webhooks`, json `webhooks`.
- `addWebhookDeliveries([{ id?, webhookId, eventId, event, data, status, attempts, nextAt, createdAt }])` returns the number added (`id` defaults to `wd_<uuid>`; `data` holds ids only);
  `getWebhookDelivery(id)`; `listWebhookDeliveries({ webhookId, status, limit, offset })` newest first; `countWebhookDeliveries({ webhookId, status })`.
  A delivery is `{ id, webhookId, eventId, event, data, status 'pending'|'sent'|'failed'|'dead', attempts, nextAt, lastCode, lastError, lastAt, resentAt, createdAt }`.
- `dueWebhookDeliveries({ now, webhookIds, limit })`: deliveries with status `pending` or `failed` and `nextAt` ≤ `now`, for the given webhooks only (array; absent = all), by
  `nextAt` then id (limit ≤ 200).
- `updateWebhookDelivery(id, patch, { fromStatus })` changes only `status`, `attempts`, `nextAt`, `lastCode`, `lastError`, `lastAt`, `resentAt`; with `fromStatus` the stored status
  must match. Returns the delivery, or `null` when it is missing or the status did not match (so two workers never both send or resend one delivery).
- `countWebhookDeliveriesBefore({ before })` / `deleteWebhookDeliveriesBefore({ before, limit })` count and remove finished deliveries (`sent` or `dead`) created before `before`,
  oldest first, for the retention rule `webhookDeliveries`; waiting ones are never removed. PostgreSQL `scx_webhook_deliveries` (indexes (status, next_at), (webhook_id, created_at)),
  json `webhookDeliveries`.
- `listApiPeople({ unitIds, after, limit })` → `[{ id, studentId, name, email, orgUnitId, roles [{ roleId, scopeUnitId }], active }]` sorted by id (code-point order), only ids after
  `after`, `unitIds` an array limits the home units (absent = all), limit ≤ 201 (the caller asks one more to know whether a next page exists). Read only.
### Optional: backups

The json adapter writes its in-memory data to a backup file; PostgreSQL backups use `pg_dump` and need no adapter method. Without this method a json installation has no
Backups page (the system stays off).

- `snapshotTo(file)` → `{ bytes, tables }`: writes the whole data set as one JSON document to `file`, created new (`wx`, mode 0600, synced, then linked in place so an
  existing file is never overwritten) and returns the size in bytes and the number of rows per collection (`{ users: 120, 'records.items': 5, ... }`, names only, no data).
  It must not change the data and must not be interleaved with a write (the json adapter's data is read in one synchronous `JSON.stringify`).

### Admissions

Applicants live in a separate admissions database with its own adapters and methods; the main adapter needs nothing
for it. See `server/db/ADMISSIONS_CONTRACT.md`.

### Optional: admissions enrolment

The one link from the main database to an applicant: which application became which account. Without these methods enrolment and
the Enrol tab are absent (404). PostgreSQL `scx_admission_enrolments` and `scx_admission_counters`, json `admissionEnrolments` and
`admissionCounters`. An enrolment row is `{ applicationId, studentId, counterKey, seq, userId|null, status 'claimed'|'done', by, at, doneAt }`;
it holds no name, email or other personal data.

- `claimAdmissionEnrolment({ applicationId, counterKey, before, after, width, by, at })` → row. Returns the existing row when the
  application was claimed before (no new number). Otherwise takes the next number of the counter `counterKey` (from 1, per key) and
  makes the student ID `before + seq (padded to width digits) + after`; a number whose ID (case-insensitive) is already an account's
  student number or another claim is passed over. The counter step and the new row are one step (PostgreSQL: one transaction with the
  counter row locked; json: no await between them), so under any number of claims at once no ID is given twice, none is reused and
  only IDs taken by other accounts leave a gap. A number above `10^width - 1` throws `ConflictError('student_id_full')`. `before` and
  `after` match `^[A-Za-z0-9-]{0,40}$`, `counterKey` matches `^[A-Za-z0-9_-]{1,81}$`, `width` 1–9 (else `TypeError`).
- `getAdmissionEnrolment(applicationId)` → row or `null`; `listAdmissionEnrolments({ applicationIds })` (≤ 500 ids) → rows.
- `finishAdmissionEnrolment(applicationId, { userId, at })` → the row with `userId` set and `status: 'done'` (once; a repeat with the same
  user returns it unchanged), `null` when the application was never claimed, `ConflictError('userId')` when the row already has another
  user (the stored user is never replaced) or the user belongs to another row.

### Optional: scheduled jobs on several processes, emails sent once

Without these methods the job runner (`server/lib/jobs.js`) and the reminders work as before, in one process. PostgreSQL
`scx_job_runs` and `scx_sent_once`; json keeps the job runs in memory (the json adapter is one process) and the sent marks in `sentOnce`.
Times are milliseconds from the caller's clock (`now`), so both adapters decide the same way.

- `claimJobRun(name, { holder, leaseMs, gapMs, now })` → `true` when this `holder` may run the job now: nobody holds it (`leaseUntil <= now`)
  and, when `gapMs > 0`, its last run that finished well started at least `gapMs` before `now`. It then holds it until `now + leaseMs`.
  One atomic step (PostgreSQL: one `INSERT … ON CONFLICT DO UPDATE … WHERE`), so of two processes asking at once only one gets `true`.
- `renewJobRun(name, { holder, leaseMs, now })` → `true` when `holder` still holds it; the hold now lasts until `now + leaseMs`.
- `endJobRun(name, { holder, ok, now })` → `true` when `holder` held it; the hold ends at `now`, and with `ok: true` the run's start
  becomes the last run that finished well. A failed run leaves that mark, so the job may be tried again before its interval.
- `claimOnce(key, { days, now })` → `true` the first time `key` (text, 1–500 characters; stored as its SHA-256) is claimed within
  `days` (1–3650, default 60), `false` while an earlier claim is kept. Used before an email that must go only once.
- `existingCaseIds(ids)` → the ids of those cases that exist (one query), for the start-up move of open requests.

Sign-in sessions for several server processes (`server/lib/session-db.js`, used with PostgreSQL outside demo mode). PostgreSQL
`scx_web_sessions`, json `webSessions`. A row is `{ key, userId, expiresAt, lastSeen, device, createdAt }` (times in milliseconds);
`key` is the SHA-256 (base64url) of the session token, never the token, and matches `^[A-Za-z0-9_-]{20,100}$` (else `TypeError`).

- `createWebSession(row, { maxPerUser })` → `true`. Saves the row (a row with the same key is replaced), then removes that person's
  oldest rows (by `createdAt`) beyond `maxPerUser` (default 10), in one transaction.
- `getWebSession(key, { now })` → the row, or `null` when there is none or it ended (`expiresAt <= now`).
- `touchWebSession(key, lastSeen)` → `true` when the row exists; `lastSeen` only moves forward.
- `listWebSessions(userId, { now })` → that person's rows that have not ended, oldest first.
- `deleteWebSessions({ key, userId, createdBefore, expiredBy })` → how many rows were removed: every row that matches any of the
  given conditions (`createdAt < createdBefore`, `expiresAt <= expiredBy`); none given removes nothing.

One-time steps for several server processes (`server/lib/reset-links.js`: password and invitation links, `kind` `link`; used with
PostgreSQL outside demo mode, else the links stay in the private folder). PostgreSQL `scx_signin_steps`, json `signInSteps`. A step is
`{ key, kind, userId, data, expiresAt }`; `key` is the SHA-256 (base64url) of the token, never the token. Each call is one atomic step.

- `saveSignInStep(step, { now })` → `true`, or `false` when the same `kind` and `key` is there already (it is kept). Removes ended steps.
- `takeSignInStep(kind, key, { now })` → the step, now taken, or `null` when it is missing, taken or ended. Only one caller gets it.
- `returnSignInStep(kind, key)` → `true` when a taken step may be taken again; `false` when it was ended meanwhile.
- `finishSignInStep(kind, key)` → `true` when a taken step was still there; it is removed.
- `listSignInSteps(kind, userId, { now })` → that person's steps that have not ended, taken ones too.
- `endSignInSteps(kind, userId, { exceptKey, exceptData })` → how many were removed, taken ones too: all but the one with `exceptKey`
  and those whose `data` holds every value in `exceptData`.

Sign-ins under way, in the same table (`server/lib/signin-steps.js`, PostgreSQL outside demo mode; without all of these methods and
`endSignInSteps`, or without the counts below, they stay in the memory of one process). PostgreSQL only. Kinds: `second-step`,
`demo-pass`, `passkey-add`, `passkey-sign-in`, `sso` and `proof`. For passkeys and `sso` the `userId` is the SHA-256 of the place that
started it, not an account. `data` of `sso` holds the nonce and the PKCE verifier as they are (useless without the client secret);
`data` of `proof` holds a SHA-256 of the password hash, never the hash.

- `startSignInStep(step, { max, total, replaceOldest, now })` → `0` when saved, else the seconds until a place is free: at most `max`
  steps of one `userId` and `total` of one kind (`0` = no limit; calls at the same moment may go a few over). With `replaceOldest` the
  oldest of that `userId` give way.
- `useSignInStep(kind, key, { userId, now })` → the step, removed, or `null` when it is missing, ended or not of that `userId`. Only one
  caller gets it.
- `trySignInStep(kind, key, { max, now })` → the step when fewer than `max` tries are counted or running (this one now runs), else `null`.
  `endSignInTry(kind, key, { counts, max })` ends it → `true` while tries are left; at `max` wrong ones the step is removed.
- `sweepSignInSteps({ now })` → how many ended steps were removed.

Roles, units and pauses shared by several server processes (`server/lib/shared-state.js`, used with PostgreSQL outside demo
mode; without this method each process reads them only when it starts or changes them itself). PostgreSQL only.

- `sharedStamps()` → `{ org, holds }`, two texts that differ whenever a role or unit (`org`) or a pause (`holds`) was added,
  changed or removed by anyone. The server asks before it looks at the rights of an account, and again after it has read
  the body of a request, so it must be one quick query. `holds` may also change when an old pause ends.

Counts of wrong passwords and codes shared by several server processes (`server/lib/attempts.js`, used with PostgreSQL
outside demo mode; without all of these methods each process counts in memory). PostgreSQL only: `scx_attempts`. `key` and
`group` are SHA-256 (base64url), never the account or address; times are milliseconds from the caller's clock. Each count is one
atomic statement. PostgreSQL does not wait for the disk to save it, so a crash of the database can lose the last moment of counts.

- `takeAttempt(key, { max, windowMs, now })` → `0` when this try fits, else the seconds to wait. `attemptBlocked(key, { max, now })`,
  `undoAttempt(key)` and `resetAttempt(key)` look, give one try back and start over.
- `takeSpread(group, key, { max, windowMs, now })` → `'new'`, `'before'` (counted already) or `''` when the group has `max` keys.
  `removeSpread(group, key)` gives the place back.
- `beginGuess(key, { max, now })` → `0`, or the seconds to wait while the key is locked or `max` tries are counted or running. A try that
  never ends stops counting after two minutes. `releaseGuess(key)`, `succeedGuess(key)` and
  `failGuess(key, { max, windowMs, firstWaitMs, maxWaitMs, now })` → `{ wait, trips }` end it. The wait doubles as in `createFailureLock`.
- `restoreGuess(key, state)` saves a wait from `login-locks.json`, unless the key is there.
- `saveMark(group, key, { at, keepMs, maxPerGroup })` and `hasMark(key, { now })`: the addresses a person signed in from.
  `countMarks(group, { now })` → how many are kept; with one mark per running process it counts them (`server/lib/processes.js`).
- `sweepAttempts({ now })` → how many ended rows were removed.

### Optional: accounts without their secrets

Counting, exports, imports and nightly checks go through every account and need neither password hashes nor two-step secrets
(`server/lib/account-facts.js`). Without these methods the server takes the rows of `listUsers` and drops the rest at once.

- `listAccountFacts({ role, roleId, active, afterId, limit })` → the next `limit` accounts after `afterId`, by id (compared as bytes):
  `{ id, studentId, email, name, faculty, role, directoryId, signedUp, advisorId, advisorRecords, orgUnitId, roles, withheld, confirmed,
  createdAt, active, staffFaculties, mustChangePassword, invited, hasPassword, twoFactor: { enabled } }`. Never `passwordHash`, a two-step
  secret or a backup code: `hasPassword` and `invited` are booleans.
- `twoFactorSecrets({ startsWith, limit })` → at most `limit` stored two-step secrets (also those being set up) that start with that text.
  The server asks for a few sealed ones to see whether its key opens them.

### Optional: several methods in one step

- `saveTogether([[method, ...args], …])` → the answers in the same order. The methods run one after the other in one transaction:
  when one fails, nothing of any of them is kept, and its error is thrown. When the first answers `{ existing: true }` (it was saved
  before) the others are not run and the list has one answer. `updateCase` for a case that is not there throws `ConflictError('case')`.
  The server uses it (`server/lib/workflow/start-with.js`) to save a payment, a bank file, an instalment plan, a grade sheet, a grade
  change, a scholarship application, a claim of activity hours or a booking together with its approval case, and grades together with
  their audit rows. json: each method changes the memory at once and the file is written once, at the end; only the first method may
  refuse (the case steps are checked before anything is changed). Without this method the server calls them one after the other
  and takes the record back when the case cannot be made.

### Optional: turns for uploads

What one person keeps in all places together has a limit (`server/lib/upload-quota.js`: `SCX_UPLOAD_TOTAL_MB`,
`SCX_UPLOAD_TOTAL_FILES`). The sum is taken from the upload folder and the rows of requests, then the file is saved.

- `withUploadTurn(userId, fn)` → what `fn` returns. While `fn` runs, no other call with the same `userId` runs in any server
  process that uses this database. PostgreSQL: `pg_advisory_xact_lock` in a transaction that ends when `fn` ends, also when it fails.
  `fn` asks the database through other connections, so at most half of the pool is used for turns. Without this method (json, which is
  one process) the turns are kept in the memory of the process.

## Passwords

Store only `passwordHash`, `''` for an account that has none. Sign-in with a university account (Microsoft 365,
Google Workspace or another OpenID Connect provider) is built in (`server/api/sso.js`): it needs
`findUserBySsoSubject` and `updateUser` (see Accounts), not a change to the server. To check passwords somewhere
else (LDAP, Active Directory), keep `passwordHash` empty and replace the sign-in route in `server/api/auth.js`.
Other code reads `passwordHash` too: changing the password (`server/api/account.js`), resetting it by email
(`server/api/reset.js`), the owner check of the site mode switch (`server/api/site-mode.js`), confirming a sensitive
change (`server/lib/proof.js`) and the start-up warning about public demo passwords (`server/index.js`). With it
empty, the person cannot change a password or be sent a reset link by email, the site mode switch refuses the
account, and confirming a sensitive change asks for a two-step code or a fresh sign-in instead.
