'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { startServer, send } = require('./fuzz-server');
const { testPort } = require('../lib/ports');
const { waitingCases, serverCases, confirmGrants, firstOnServer, passPause } = require('../lib/grant-keeper');

const ENG = 'คณะวิศวกรรมศาสตร์';
const BUS = 'คณะบริหารธุรกิจ';
const MAIN = { id: 'admin', password: 'scholaryx-admin' };
const RECORDS = ['records.view', 'records.manage', 'records.approve'];

async function openSite(root) {
  const port = await testPort(undefined, 'grant confirm');
  const server = await startServer({ root, port });
  const cookies = new Map();
  const passwords = new Map([[MAIN.id, MAIN.password], ['staff-001', 'scholaryx-staff'], ['teacher-001', 'scholaryx-teacher']]);
  const ids = {};

  async function request(who, method, url, body, headers = {}) {
    const upload = Buffer.isBuffer(body);
    const res = await send(port, {
      method,
      path: url,
      body,
      timeout: 30000,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': upload ? 'application/octet-stream' : 'application/json' }),
        ...(upload ? { 'X-Scholaryx-Upload': '1' } : {}),
        ...(cookies.has(who) ? { Cookie: cookies.get(who) } : {}),
        ...headers,
      },
    });
    for (const line of [].concat(res.headers['set-cookie'] || [])) if (line.startsWith('scx_sid=')) cookies.set(who, line.split(';')[0]);
    return { status: res.status, data: res.data || {}, text: res.text, headers: res.headers };
  }

  async function signIn(who, password = passwords.get(who)) {
    cookies.delete(who);
    const res = await request(who, 'POST', '/api/auth/login', { identifier: who, password });
    assert.equal(res.status, 200, `${who}: ${JSON.stringify(res.data)}`);
  }

  const proved = (who, body = {}) => ({ ...body, password: passwords.get(who) });
  const need = (res, status = 200) => {
    assert.equal(res.status, status, JSON.stringify(res.data));
    return res.data;
  };

  async function person(id, { role = 'student', faculty = ENG } = {}) {
    const body = { studentId: id, email: `${id}@example.org`, name: `Grant ${id}`, role, faculty };
    if (role === 'staff') body.staffFaculties = [faculty];
    const made = need(await request(MAIN.id, 'POST', '/api/admin/users', proved(MAIN.id, body)), 201);
    ids[id] = made.user.id;
    await signIn(id, made.temporaryPassword);
    const next = `River-stone-2569-${crypto.randomBytes(6).toString('hex')}`;
    need(await request(id, 'POST', '/api/me/password', { current: made.temporaryPassword, next }));
    passwords.set(id, next);
    return ids[id];
  }

  const give = (who, id, home, roles) => request(who, 'POST', `/api/admin/users/${ids[id] || id}/roles`, proved(who, { orgUnitId: home, roles: roles.map(([roleId, scopeUnitId]) => ({ roleId, scopeUnitId })) }));
  const rights = async (who) => {
    await signIn(who);
    return need(await request(who, 'GET', '/api/me')).permissions.filter((p) => p.startsWith('records.'));
  };
  const decide = async (who, caseId, action, extra = {}) => {
    const seen = await request(MAIN.id, 'GET', `/api/workflow/cases/${caseId}`);
    return request(who, 'POST', `/api/workflow/cases/${caseId}/decide`, proved(who, { action, note: 'a reason', version: seen.data.case.version, ...extra }));
  };
  const audit = async () => need(await request(MAIN.id, 'GET', '/api/admin/audit')).entries;
  await signIn(MAIN.id);

  return { server, request, signIn, proved, need, person, give, rights, decide, audit, ids, passwords, port, stop: () => server.stop() };
}

async function grantConfirmHttpChecks({ check, root }) {
  let site;
  let u;
  await check('grant confirm http: a site with roles that give record rights, two admins and accounts in two faculties', async () => {
    site = await openSite(root);
    const { request, proved, need, person } = site;
    const org = need(await request(MAIN.id, 'GET', '/api/admin/org-units'));
    const named = (name) => org.units.find((x) => x.kind === 'faculty' && x.name.th === name).id;
    u = { top: org.rootId, eng: named(ENG), bus: named(BUS) };
    u.away = need(await request(MAIN.id, 'POST', '/api/admin/org-units', { kind: 'department', parentId: u.bus, code: 'gc-away', name: { en: 'gc-away', th: 'gc-away' } }), 201).unit.id;
    for (const [id, permissions] of [
      ['gc_reg', ['requests.own', 'staff.requests', ...RECORDS]],
      ['gc_plain', ['requests.own']],
      ['gc_teach', ['requests.own', 'sign.requests']],
      ['gc_income', ['requests.own', 'records.income']],
    ]) need(await request(MAIN.id, 'POST', '/api/admin/roles', proved(MAIN.id, { id, name: { en: id, th: id }, permissions })), 201);
    for (const id of ['gc-keeper', 'gc-reg2', 'gc-reg3', 'gc-plain1', 'gc-admin2', 'gc-inc1', 'gc-inc2', 'gc-adv', 'gc-pupil', 'gc-early']) await person(id);
    await person('gc-away-pupil', { faculty: BUS });
    need(await site.give(MAIN.id, 'gc-admin2', u.eng, [['admin', u.top]]));
    need(await site.give(MAIN.id, 'gc-away-pupil', u.away, [['student', u.away]]));
    need(await site.give(MAIN.id, 'gc-plain1', u.eng, [['gc_plain', u.eng]]));
    await site.signIn('gc-admin2');
  });
  if (!u) {
    if (site) await site.stop();
    return;
  }
  const { request, signIn, proved, need, give, rights, decide, audit, ids, passwords } = site;
  const keeperApproves = (res) => confirmGrants(request, 'gc-keeper', passwords.get('gc-keeper'), res);

  try {
    await check('grant confirm http: the web never gives a record right nobody has held: the first holder waits for the server, and every admin sees it in the history once confirmed there', async () => {
      const res = need(await give(MAIN.id, 'gc-keeper', u.eng, [['gc_reg', u.top]]));
      assert.deepEqual([...res.grant.first].sort(), [...RECORDS].sort(), JSON.stringify(res.grant));
      assert.equal(serverCases({ data: res }).length, 1, JSON.stringify(res.grant));
      assert.equal(res.grant.waiting.noConfirmer, true, JSON.stringify(res.grant));
      assert.deepEqual(await rights('gc-keeper'), []);
      assert.notEqual((await decide('gc-admin2', serverCases({ data: res })[0].id, 'approve')).status, 200);
      assert.ok(!(await audit()).some((e) => e.action === 'grant_first_holder'));
      await firstOnServer(site.server, root, { data: res });
      assert.deepEqual((await rights('gc-keeper')).sort(), [...RECORDS].sort());
      assert.equal(need(await request('gc-keeper', 'GET', '/api/me')).hold, undefined);
      const log = await audit();
      assert.ok(log.some((e) => e.action === 'grant_first_holder' && e.name.includes('records.view')));
      assert.ok(log.some((e) => e.action === 'grant_confirmed_on_server'));
    });

    await check('grant confirm http: a holder paused by a password reset cannot confirm, the request says the confirmers are paused, and after the pause it can', async () => {
      const reset = need(await request(MAIN.id, 'POST', `/api/admin/users/${ids['gc-keeper']}/password`, proved(MAIN.id, {})));
      await signIn('gc-keeper', reset.temporaryPassword);
      const next = `River-stone-2569-${crypto.randomBytes(6).toString('hex')}`;
      need(await request('gc-keeper', 'POST', '/api/me/password', { current: reset.temporaryPassword, next }));
      passwords.set('gc-keeper', next);
      await signIn('gc-keeper');
      const me = need(await request('gc-keeper', 'GET', '/api/me'));
      assert.ok(me.hold && Date.parse(me.hold.until) > Date.now() + 23 * 3600e3, JSON.stringify(me.hold));
      assert.deepEqual(me.permissions.filter((p) => p.startsWith('records.')), []);
      assert.notEqual((await request('gc-keeper', 'GET', `/api/records/${ids['gc-pupil']}`)).status, 200);
      const res = need(await give(MAIN.id, 'gc-early', u.eng, [['gc_reg', u.eng]]));
      const early = waitingCases({ data: res });
      assert.equal(early.length, 1, JSON.stringify(res.grant));
      assert.equal(res.grant.waiting.noConfirmer, false, JSON.stringify(res.grant));
      assert.equal(res.grant.waiting.paused, true, JSON.stringify(res.grant));
      assert.notEqual((await decide('gc-keeper', early[0].id, 'approve')).status, 200);
      assert.deepEqual(await rights('gc-early'), []);
      await passPause(site.server);
      assert.deepEqual((await rights('gc-keeper')).sort(), [...RECORDS].sort());
      assert.equal(need(await request('gc-keeper', 'GET', '/api/me')).hold, undefined);
      assert.equal((await request('gc-keeper', 'GET', `/api/records/${ids['gc-pupil']}`)).status, 200);
      await keeperApproves({ data: res });
      assert.deepEqual((await rights('gc-early')).sort(), [...RECORDS].sort());
    });

    let waiting;
    await check('grant confirm http: a second holder gets the role at once but its record rights only after a confirmation', async () => {
      const res = need(await give(MAIN.id, 'gc-reg2', u.eng, [['gc_reg', u.eng]]));
      waiting = waitingCases({ data: res });
      assert.equal(waiting.length, 1, JSON.stringify(res));
      assert.ok(res.grant.waiting.confirmers >= 1);
      assert.deepEqual(res.waiting.map((w) => w.rights.sort()), [[...RECORDS].sort()]);
      assert.deepEqual(await rights('gc-reg2'), []);
      assert.ok(need(await request('gc-reg2', 'GET', '/api/me')).permissions.includes('staff.requests'));
      assert.equal((await request('gc-reg2', 'GET', `/api/records/${ids['gc-pupil']}`)).status, 404);
    });

    await check('grant confirm http: the requester, the receiver and a second admin who holds nothing cannot confirm, and editing the flow changes nothing', async () => {
      const id = waiting[0].id;
      assert.equal((await decide(MAIN.id, id, 'approve')).data.error, 'own_case');
      assert.notEqual((await decide('gc-reg2', id, 'approve')).status, 200);
      assert.notEqual((await decide('gc-admin2', id, 'approve')).status, 200);
      const inbox = need(await request('gc-admin2', 'GET', '/api/workflow/inbox'));
      assert.ok(!inbox.items.some((c) => c.id === id));
      const steps = [{ id: 'admins', name: { en: 'Admins', th: 'ผู้ดูแล' }, approvers: [{ kind: 'role', roleId: 'admin' }], mode: 'any' }];
      need(await request('gc-admin2', 'POST', '/api/admin/workflow/flows/access.grant', proved('gc-admin2', { steps })));
      const again = need(await give(MAIN.id, 'gc-reg3', u.eng, [['gc_reg', u.bus]]));
      const other = waitingCases({ data: again })[0].id;
      assert.notEqual((await decide('gc-admin2', other, 'approve')).status, 200);
      need(await request('gc-admin2', 'POST', '/api/admin/workflow/flows/access.grant', proved('gc-admin2', { reset: true })));
      need(await give(MAIN.id, 'gc-reg3', u.eng, [['gc_plain', u.eng]]));
      assert.deepEqual(await rights('gc-reg3'), []);
    });

    await check('grant confirm http: a delegate who holds nothing cannot confirm for a holder', async () => {
      const ends = new Date(Date.now() + 864e5).toISOString();
      assert.equal(need(await request('gc-keeper', 'POST', '/api/me/delegations', proved('gc-keeper', { to: 'gc-admin2', endsAt: ends })), 400).fields.to, 'no_shared_duty');
      assert.notEqual((await decide('gc-admin2', waiting[0].id, 'approve')).status, 200);
    });

    await check('grant confirm http: a holder over the unit confirms with the password; the person then has the rights and the history says so', async () => {
      await signIn('gc-keeper');
      assert.equal((await request('gc-keeper', 'POST', `/api/workflow/cases/${waiting[0].id}/decide`, { action: 'approve', version: (await request(MAIN.id, 'GET', `/api/workflow/cases/${waiting[0].id}`)).data.case.version })).data.error, 'proof_needed');
      await keeperApproves({ data: { grant: { waiting: { cases: waiting } } } });
      assert.deepEqual((await rights('gc-reg2')).sort(), [...RECORDS].sort());
      assert.ok((await audit()).some((e) => e.action === 'grant_confirmed'));
    });

    await check('grant confirm http: a case no longer matching the account is stale; a cancelled or rejected one leaves the rights held back and can be asked again', async () => {
      const first = need(await give(MAIN.id, 'gc-reg3', u.eng, [['gc_reg', u.eng]]));
      const id = waitingCases({ data: first })[0].id;
      need(await give(MAIN.id, 'gc-reg3', u.eng, [['gc_plain', u.eng]]));
      assert.equal((await decide('gc-keeper', id, 'approve')).data.error, 'grant_stale');
      need(await decide('gc-keeper', id, 'reject'));
      const second = need(await give(MAIN.id, 'gc-reg3', u.eng, [['gc_reg', u.eng]]));
      const id2 = waitingCases({ data: second })[0].id;
      need(await request(MAIN.id, 'POST', `/api/workflow/cases/${id2}/cancel`, {}));
      assert.deepEqual(await rights('gc-reg3'), []);
      const asked = need(await give(MAIN.id, 'gc-reg3', u.eng, [['gc_reg', u.eng]]));
      assert.equal(waitingCases({ data: asked }).length, 1, JSON.stringify(asked));
      await keeperApproves({ data: asked });
      assert.deepEqual((await rights('gc-reg3')).sort(), [...RECORDS].sort());
    });

    await check('grant confirm http: adding a record right to a role with members waits as a whole; the other changes apply', async () => {
      const res = need(await request(MAIN.id, 'POST', '/api/admin/roles/gc_plain', proved(MAIN.id, { permissions: ['requests.own', 'sign.requests', 'records.view'] })));
      assert.deepEqual(res.role.permissions, ['requests.own', 'sign.requests']);
      assert.deepEqual(res.grant.rights, ['records.view']);
      assert.deepEqual(await rights('gc-plain1'), []);
      const preview = need(await request(MAIN.id, 'POST', '/api/admin/grants/preview', { roleId: 'gc_teach', permissions: ['requests.own', 'sign.requests', 'records.view'] }));
      assert.deepEqual(preview.waits, []);
      await keeperApproves({ data: res });
      assert.deepEqual(await rights('gc-plain1'), ['records.view']);
      need(await request(MAIN.id, 'POST', '/api/admin/roles/gc_plain', proved(MAIN.id, { permissions: ['requests.own'] })));
    });

    await check('grant confirm http: moving a unit under the reach of record holders waits for a confirmation', async () => {
      const res = need(await request(MAIN.id, 'POST', `/api/admin/org-units/${u.away}`, proved(MAIN.id, { parentId: u.eng })));
      assert.equal(res.unit.parentId, u.bus);
      assert.ok(res.grant.unit);
      assert.equal((await request('gc-reg2', 'GET', `/api/records/${ids['gc-away-pupil']}`)).status, 404);
      await keeperApproves({ data: res });
      const now = need(await request(MAIN.id, 'GET', '/api/admin/org-units')).units.find((x) => x.id === u.away);
      assert.equal(now.parentId, u.eng);
      assert.equal((await request('gc-reg2', 'GET', `/api/records/${ids['gc-away-pupil']}`)).status, 200);
    });

    await check('grant confirm http: new accounts and an accounts import with a role that gives a record right wait, one case per import', async () => {
      const staffRole = need(await request(MAIN.id, 'GET', '/api/admin/roles')).roles.find((r) => r.id === 'staff').permissions;
      const added = need(await request(MAIN.id, 'POST', '/api/admin/roles/staff', proved(MAIN.id, { permissions: [...staffRole, 'records.view'] })));
      await keeperApproves({ data: added });
      const preview = need(await request(MAIN.id, 'POST', '/api/admin/grants/preview', { role: 'staff', faculty: ENG, staffFaculties: [ENG] }));
      assert.deepEqual(preview.waits, ['records.view']);
      const made = need(await request(MAIN.id, 'POST', '/api/admin/users', proved(MAIN.id, { studentId: 'gc-new-staff', email: 'gc-new-staff@example.org', name: 'Grant new staff', role: 'staff', faculty: ENG, staffFaculties: [ENG] })), 201);
      assert.equal(waitingCases({ data: made }).length, 1, JSON.stringify(made.grant));
      assert.ok(made.user.withheld.some((w) => w.rights.includes('records.view')));
      const csv = Buffer.from(`student_id,email,name,faculty,role,staff_faculties\ngc-imp-1,gc-imp-1@example.org,Import one,${ENG},staff,${ENG}\ngc-imp-2,gc-imp-2@example.org,Import two,${ENG},staff,${ENG}\n`, 'utf8');
      const pre = need(await request(MAIN.id, 'POST', '/api/imports/accounts/preview', csv, { 'X-File-Name': 'accounts.csv' }));
      const done = need(await request(MAIN.id, 'POST', '/api/imports/accounts/commit', proved(MAIN.id, { token: pre.token })));
      const result = done.result || done;
      assert.equal(waitingCases({ data: result }).length, 1, JSON.stringify(done).slice(0, 400));
      const view = need(await request('gc-keeper', 'GET', `/api/workflow/cases/${waitingCases({ data: result })[0].id}?lang=en`)).case;
      assert.ok(view.details.filter((d) => d.label.en === 'To').length === 2, JSON.stringify(view.details));
      assert.ok(view.details.some((d) => d.label.en === 'Rights' && d.value.includes('student records')));
      need(await request(MAIN.id, 'POST', '/api/admin/roles/staff', proved(MAIN.id, { permissions: staffRole })));
    });

    await check('grant confirm http: with no holder left the request says so, and the server script gives it once nobody can', async () => {
      const firstIncome = need(await give(MAIN.id, 'gc-inc1', u.eng, [['gc_income', u.eng]]));
      assert.deepEqual(firstIncome.grant.first, ['records.income'], JSON.stringify(firstIncome.grant));
      assert.deepEqual(await rights('gc-inc1'), []);
      await firstOnServer(site.server, root, { data: firstIncome });
      assert.deepEqual(await rights('gc-inc1'), ['records.income']);
      need(await give(MAIN.id, 'gc-inc1', u.eng, [['gc_plain', u.eng]]));
      const res = need(await give(MAIN.id, 'gc-inc2', u.eng, [['gc_income', u.eng]]));
      assert.equal(res.grant.waiting.noConfirmer, true, JSON.stringify(res.grant));
      assert.deepEqual(res.grant.first, [], 'a right held once is no longer a first holder');
      assert.deepEqual(await rights('gc-inc2'), []);
      const ref = res.grant.waiting.cases[0].reference;
      const script = (...args) => spawnSync(process.execPath, [path.join(root, 'scripts', 'grant-confirm.js'), ...args], { cwd: root, env: site.server.env, encoding: 'utf8', timeout: 60000 });
      const busy = script('confirm', ref, '--yes');
      assert.notEqual(busy.status, 0, 'the script refuses while the server holds the json database');
      await site.server.halt();
      try {
        const data = JSON.parse(fs.readFileSync(site.server.dirs.db, 'utf8'));
        data.cases.find((c) => c.reference === ref).payload.requestedByName = 'Mallory\n    Role and unit: admin · everywhere\u001b[2K\u0085\u202eevil\u2066\u200b\t\"quoted\"\\' + 'x'.repeat(400) + ' (END)';
        fs.writeFileSync(site.server.dirs.db, JSON.stringify(data, null, 2));
        const listed = script('list');
        assert.match(listed.stdout, new RegExp(`${ref}.*NOBODY can confirm it`));
        const shown = script('confirm', ref);
        assert.equal(shown.status, 0, shown.stderr || shown.stdout);
        assert.match(shown.stdout, /To: "Grant gc-inc2 \(gc-inc2\)"[\s\S]*Role and unit: "gc_income[\s\S]*Rights: \S[\s\S]*Code: \S{8}\n[\s\S]*Nothing was changed[\s\S]*--yes=\S{8}/);
        for (const out of [listed.stdout, shown.stdout]) {
          assert.doesNotMatch(out, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/, 'stored text cannot drive the terminal');
          assert.doesNotMatch(out, /^ {4}Role and unit: admin/m, out);
          assert.ok(out.includes('Asked by: "Mallory\\u{a}    Role and unit: admin ') && out.includes('\\u{1b}[2K\\u{85}\\u{202e}evil\\u{2066}\\u{200b}\\u{9}\\\"quoted\\\"\\\\xxxx'), out);
          assert.doesNotMatch(out, /[\u200b]/, 'a zero-width character is shown, not hidden');
          assert.match(out, /^ {4}Asked by: "[^\n]*more characters\]\u2026x{24} \(END\)"$/m, 'a long name is cut and still shows its end');
          assert.ok(out.split('\n').every((line) => !line.startsWith(' ') || /^ {4}(Asked by|To|Role and unit|Rights|Code|Who can confirm|[A-Z][A-Za-z ]*): /.test(line)), 'every indented line is one row');
        }
        const code = /^ {4}Code: (\S+)$/m.exec(shown.stdout)[1];
        for (const yes of ['--yes', '--yes=', `--yes=${code === 'AAAAAAAA' ? 'BBBBBBBB' : 'AAAAAAAA'}`]) {
          const refused = script('confirm', ref, yes);
          assert.equal(refused.status, 1, `${yes}: ${refused.stdout}`);
          assert.ok(refused.stderr.includes('Nothing was changed') && refused.stderr.includes(`--yes=${code}`), refused.stderr);
        }
        assert.match(script('list').stdout, new RegExp(`${ref}.*NOBODY can confirm it`), 'without the code nothing is confirmed');
        const done = script('confirm', ref, `--yes=${code}`);
        assert.equal(done.status, 0, done.stderr || done.stdout);
        assert.match(done.stdout, /Grant gc-inc2[\s\S]*is confirmed/);
      } finally {
        await site.server.restart();
      }
      assert.deepEqual(await rights('gc-inc2'), ['records.income']);
      assert.ok((await audit()).some((e) => e.action === 'grant_confirmed_on_server'));
    });

    await check('grant confirm http: the server script refuses while a server of this installation runs, whatever its database; a stopped server does not block it, an unreadable note does', async () => {
      const env = { ...site.server.env, SCX_DB_ADAPTER: 'postgres', SCX_DB_URL: 'postgres://scx:none@127.0.0.1:9/scx_none_test' };
      const script = (...args) => spawnSync(process.execPath, [path.join(root, 'scripts', 'grant-confirm.js'), ...args], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
      const running = /Scholaryx is running|Cannot tell whether Scholaryx is running/;
      for (const args of [['list'], ['confirm', 'WF-00000000', '--yes']]) {
        const busy = script(...args);
        assert.equal(busy.status, 1, busy.stdout);
        assert.match(busy.stderr, /running \(process \d+, port \d+\) for this installation[\s\S]*Stop the server first/);
      }
      const installNote = JSON.parse(fs.readFileSync(path.join(site.server.dirs.private, 'site-mode.server'), 'utf8'));
      const startedAt = require('../../server/lib/running-server').startTimeOf(installNote.pid);
      if (startedAt) assert.equal(installNote.started, startedAt, 'the running note carries the start time of the server process');
      await site.server.halt();
      try {
        const free = script('list');
        assert.doesNotMatch(free.stderr, running, 'a stopped server still blocks the script');
        const note = path.join(site.server.dirs.private, 'site-mode.server');
        fs.writeFileSync(note, '{"pid":');
        const unknown = script('list');
        assert.equal(unknown.status, 1, unknown.stdout);
        assert.match(unknown.stderr, /Cannot tell whether Scholaryx is running[\s\S]*Stop the server first/);
        fs.rmSync(note, { force: true });
      } finally {
        await site.server.restart();
      }
    });

    await check('grant confirm http: a new or changed account name with control or text-direction characters is refused, by the form and by an import', async () => {
      for (const name of ['Eve\n    Role and unit: admin', 'Eve\u202eevil', 'Eve\u001b[2K', 'Eve\u0085x', 'Eve\u2066x', 'Eve\u200fx']) {
        const made = await request(MAIN.id, 'POST', '/api/admin/users', proved(MAIN.id, { studentId: 'gc-ctrl', email: 'gc-ctrl@example.org', name, role: 'student', faculty: ENG }));
        assert.equal(made.status, 400, JSON.stringify(made.data));
        assert.ok(JSON.stringify(made.data).includes('"name":"invalid"'), JSON.stringify(made.data));
        const edited = await request(MAIN.id, 'POST', `/api/admin/users/${ids['gc-pupil']}`, proved(MAIN.id, { name }));
        assert.equal(edited.status, 400, JSON.stringify(edited.data));
      }
      need(await request(MAIN.id, 'POST', `/api/admin/users/${ids['gc-pupil']}`, proved(MAIN.id, { name: 'นาย ทดสอบ ภาษาไทย' })));
      const csv = Buffer.from(`student_id,email,name,faculty,role\ngc-ctrl-imp,gc-ctrl-imp@example.org,Eve\u202eevil,${ENG},student\n`, 'utf8');
      const pre = need(await request(MAIN.id, 'POST', '/api/imports/accounts/preview', csv, { 'X-File-Name': 'accounts.csv' }));
      assert.ok(!pre.token && pre.invalid === 1 && JSON.stringify(pre.errors).includes('"invalid"'), JSON.stringify(pre).slice(0, 600));
      assert.equal(need(await request(MAIN.id, 'GET', '/api/admin/users?q=gc-ctrl')).users.length, 0);
    });

    await check('grant confirm http: a server that cannot leave its running note in the private folder does not start, before it opens the database', async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-note-'));
      try {
        const env = {
          ...site.server.env, PORT: String(await testPort(undefined, 'grant confirm note')), SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_PRIVATE_DIR: path.join(tmp, 'private'),
          SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_BACKUP_DIR: path.join(tmp, 'backups'),
        };
        fs.mkdirSync(path.join(tmp, 'private', 'site-mode.server'), { recursive: true });
        const out = spawnSync(process.execPath, ['server/index.js'], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
        assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
        assert.match(out.stderr, /site-mode\.server[\s\S]*does not start/);
        assert.doesNotMatch(out.stdout, /Scholaryx is running on/);
        assert.equal(fs.existsSync(path.join(tmp, 'db.json')), false, 'the database was opened');
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    await check('grant confirm http: a right nobody has held, given to two people in one save, waits in one server case per person', async () => {
      need(await request(MAIN.id, 'POST', '/api/admin/roles', proved(MAIN.id, { id: 'gc_sens', name: { en: 'gc_sens', th: 'gc_sens' }, permissions: ['requests.own'] })), 201);
      for (const id of ['gc-twin1', 'gc-twin2']) {
        await site.person(id);
        need(await give(MAIN.id, id, u.eng, [['gc_sens', u.eng]]));
      }
      const res = need(await request(MAIN.id, 'POST', '/api/admin/roles/gc_sens', proved(MAIN.id, { permissions: ['requests.own', 'records.sensitive'] })));
      const g = res.grant.waiting ? res.grant : res.grant.members;
      const cases = serverCases({ data: { grant: g } });
      assert.equal(cases.length, 2, JSON.stringify(res.grant));
      const named = [];
      for (const c of cases) {
        const view = need(await request(MAIN.id, 'GET', `/api/workflow/cases/${c.id}?lang=en`)).case;
        const to = view.details.filter((d) => d.label.en === 'To').map((d) => d.value);
        assert.equal(to.length, 1, JSON.stringify(view.details));
        named.push(to[0]);
      }
      assert.deepEqual(named.sort(), ['Grant gc-twin1 (gc-twin1)', 'Grant gc-twin2 (gc-twin2)']);
    });

    await check('grant confirm http: an advisor link made by an admin without records.manage shows the record only after a holder confirms; signing works at once', async () => {
      need(await give(MAIN.id, 'gc-adv', u.eng, [['gc_teach', u.eng]]));
      await signIn('gc-adv');
      const token = need(await request(MAIN.id, 'POST', '/api/proof/token', proved(MAIN.id, { purpose: 'timetable_import' }))).token;
      const csv = Buffer.from('student_id,advisor_id\ngc-pupil,gc-adv\n', 'utf8');
      const res = need(await request(MAIN.id, 'POST', '/api/admin/timetable/import/advisors', csv, { 'X-File-Name': 'advisors.csv', 'X-Scholaryx-Proof-Token': token }));
      assert.ok(res.grant && res.grant.advisors, JSON.stringify(res));
      assert.equal((await request('gc-adv', 'GET', `/api/records/${ids['gc-pupil']}`)).status, 404);
      await keeperApproves({ data: res });
      assert.equal((await request('gc-adv', 'GET', `/api/records/${ids['gc-pupil']}`)).status, 200);
    });

    await check('grant confirm http: an advisor cannot make themselves a teacher again to see their advisees\' records', async () => {
      const roles = [['admin', u.top], ['gc_plain', u.eng]];
      assert.equal((await give(MAIN.id, 'gc-adv', u.eng, roles)).data.error, 'second_admin_needed');
      await signIn('gc-admin2');
      const [asked] = need(await request('gc-admin2', 'GET', '/api/admin/confirmations')).items;
      need(await request('gc-admin2', 'POST', `/api/admin/confirmations/${asked.id}`, proved('gc-admin2', { decision: 'confirm' })));
      need(await give(MAIN.id, 'gc-adv', u.eng, roles));
      await signIn('gc-adv');
      const res = await request('gc-adv', 'POST', '/api/admin/roles/gc_plain', proved('gc-adv', { permissions: ['requests.own', 'sign.requests'] }));
      assert.equal(res.data.error, 'records_no_self_grant', JSON.stringify(res.data));
      assert.equal((await request('gc-adv', 'GET', `/api/records/${ids['gc-pupil']}`)).status, 404);
    });

    await check('grant confirm http: a certificate fills record fields only for an issuer who may see them', async () => {
      const template = need(await request(MAIN.id, 'GET', '/api/admin/docgen/templates/student_status')).template;
      for (const lang of Object.keys(template.body)) template.body[lang].push({ type: 'paragraph', text: '{{record.faculty}}' });
      need(await request(MAIN.id, 'POST', '/api/admin/docgen/templates/student_status', proved(MAIN.id, { template })));
      await signIn('staff-001');
      const res = await request('staff-001', 'POST', '/api/docgen/issue', proved('staff-001', { templateKey: 'student_status', subjectUserId: ids['gc-pupil'], lang: 'th' }));
      assert.equal(res.data.error, 'docgen_record_hidden', JSON.stringify(res.data));
    });
  } finally {
    await site.stop();
  }
}

module.exports = { grantConfirmHttpChecks };

async function grantUpgradeChecks({ check, root }) {
  await check('grant confirm: the update gives no record right to admins who also hold Registrar, Dean or Head, asks for a confirmation, and runs again or restarts without change', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const { createDb } = require('../../server/db');
    const { createAccess } = require('../../server/lib/access');
    const { createEngine } = require('../../server/lib/workflow/engine');
    const { newUnitId } = require('../../server/lib/org');
    const P = require('../../server/lib/permissions');
    const grants = require('../../server/lib/grants');
    const { grantRoles, upgradeCaseId } = require('../../server/lib/records/migrate');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-grant-upgrade-'));
    try {
      const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
      let top = (await db.listOrgUnits()).find((x) => x.kind === 'university' && !x.parentId);
      if (!top) top = await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'U', th: 'U' }, subtype: '', siteCode: '', active: true, sort: 0 });
      if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
      const fac = await db.createOrgUnit({ id: newUnitId(), kind: 'faculty', parentId: top.id, code: 'gu-fac', name: { en: 'F', th: 'F' }, subtype: 'faculty', siteCode: '', active: true, sort: 1 });
      const make = (id, roles) => db.createUser({ studentId: id, email: `${id}@example.org`, name: id, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: fac.id, roles });
      const adminReg = await make('gu-admin-reg', [{ roleId: 'admin', scopeUnitId: top.id }, { roleId: 'registrar', scopeUnitId: fac.id }]);
      const adminDean = await make('gu-admin-dean', [{ roleId: 'admin', scopeUnitId: top.id }, { roleId: 'dean', scopeUnitId: fac.id }]);
      const reg = await make('gu-reg', [{ roleId: 'registrar', scopeUnitId: fac.id }]);
      const head = await make('gu-head', [{ roleId: 'department_head', scopeUnitId: fac.id }]);
      let overrides = {};
      const audits = [];
      const settings = { audit: (e) => audits.push(e), get: () => overrides, getOverrides: () => JSON.parse(JSON.stringify(overrides)), saveOverrides: (o) => { overrides = o; } };
      const start = async () => {
        const access = createAccess({});
        await access.reload(db);
        const engine = createEngine({ db, access, settings, log: { warn() {}, log() {} } });
        const ctx = { db, settings, access, workflow: engine };
        grants.attach(ctx);
        return { access, engine };
      };
      const first = await start();
      await grantRoles({ db, access: first.access, settings });
      await grants.ctxOf(db).latchAtStart();
      const can = async (access, u, k) => access.can(await db.findUserById(u.id), k, { orgUnitId: fac.id });
      assert.ok(await can(first.access, reg, 'records.manage'));
      assert.ok(await can(first.access, head, 'records.view'));
      assert.equal(await can(first.access, adminReg, 'records.view'), false);
      assert.equal(await can(first.access, adminDean, 'records.view'), false);
      assert.ok(await can(first.access, adminReg, 'staff.requests'), 'the other registrar rights stay');
      const cases = await db.listCases({ type: grants.TYPE, status: 'pending', limit: 50 });
      assert.deepEqual(cases.map((c) => c.id).sort(), [upgradeCaseId(adminReg.id, 'registrar'), upgradeCaseId(adminDean.id, 'dean')].sort());
      const regCase = cases.find((c) => c.id === upgradeCaseId(adminReg.id, 'registrar'));
      assert.ok(await grants.ctxOf(db).eligible(regCase, await db.findUserById(reg.id)));
      assert.equal(await grants.ctxOf(db).eligible(regCase, await db.findUserById(adminDean.id)), false);
      assert.ok(audits.some((e) => e.action === 'record_roles_withheld_from_admins'));
      assert.ok(overrides.protectedRights.everHeld['records.view']);
      const before = JSON.stringify([await db.findUserById(adminReg.id), await db.listRoles()]);
      assert.deepEqual(await grantRoles({ db, access: first.access, settings }), []);
      overrides = { ...overrides, recordsSetup: { ...overrides.recordsSetup, roles: false } };
      assert.deepEqual(await grantRoles({ db, access: first.access, settings }), []);
      assert.equal(JSON.stringify([await db.findUserById(adminReg.id), await db.listRoles()]), before);
      assert.equal((await db.listCases({ type: grants.TYPE, limit: 50 })).length, 2);
      const again = await start();
      assert.equal(await can(again.access, adminReg, 'records.view'), false, 'still held back after a restart');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

module.exports.grantUpgradeChecks = grantUpgradeChecks;
