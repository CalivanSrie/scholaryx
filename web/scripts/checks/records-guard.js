'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { startServer, send } = require('./fuzz-server');
const { testPort } = require('../lib/ports');
const { confirmGrants, passPause, firstOnServer } = require('../lib/grant-keeper');

const ENG = 'คณะวิศวกรรมศาสตร์';
const BUS = 'คณะบริหารธุรกิจ';
const MAIN = { id: 'admin', password: 'scholaryx-admin' };
const KEEPER = 'rg-keeper';
const RECORD_RIGHTS = ['records.view', 'records.manage', 'records.approve', 'records.sensitive', 'records.income'];
const RECORD_TYPES = ['record.change', 'record.evidence', 'record.sensitive', 'record.registry', 'record.import'];
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1');

async function openSite(root) {
  const port = await testPort(undefined, 'records guard');
  const server = await startServer({ root, port });
  const cookies = new Map();
  const passwords = new Map([[MAIN.id, MAIN.password]]);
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

  await signIn(MAIN.id);

  async function person(id, roles, home, { role = 'student', faculty = ENG } = {}) {
    const body = { studentId: id, email: `${id}@example.org`, name: `Guard ${id}`, role, faculty };
    if (role === 'staff') body.staffFaculties = [faculty];
    const made = need(await request(MAIN.id, 'POST', '/api/admin/users', proved(MAIN.id, body)), 201);
    ids[id] = made.user.id;
    await signIn(id, made.temporaryPassword);
    const next = `River-stone-2569-${crypto.randomBytes(6).toString('hex')}`;
    need(await request(id, 'POST', '/api/me/password', { current: made.temporaryPassword, next }));
    passwords.set(id, next);
    if (roles) {
      const give = () => request(MAIN.id, 'POST', `/api/admin/users/${ids[id]}/roles`, proved(MAIN.id, { orgUnitId: home, roles: roles.map(([roleId, scopeUnitId]) => ({ roleId, scopeUnitId })) }));
      let given = await give();
      if (given.data.error === 'second_admin_needed') {
        const [asked] = need(await request('rg-admin', 'GET', '/api/admin/confirmations')).items;
        need(await request('rg-admin', 'POST', `/api/admin/confirmations/${asked.id}`, proved('rg-admin', { decision: 'confirm' })));
        given = await give();
      }
      need(given);
      if (id === KEEPER) await firstOnServer(server, root, given);
      else if (passwords.has(KEEPER)) await confirmGrants(request, KEEPER, passwords.get(KEEPER), given);
      await signIn(id);
    }
    return ids[id];
  }

  async function proofToken(who, purpose) {
    return need(await request(who, 'POST', '/api/proof/token', proved(who, { purpose }))).token;
  }

  return { request, signIn, proved, need, person, proofToken, ids, passwords, passPause: () => passPause(server), stop: () => server.stop() };
}

async function setUp(site) {
  const { request, proved, need, person } = site;
  const org = need(await request(MAIN.id, 'GET', '/api/admin/org-units'));
  const named = (name) => org.units.find((u) => u.kind === 'faculty' && u.name.th === name).id;
  const top = org.rootId;
  const eng = named(ENG);
  const bus = named(BUS);
  const unit = async (code, parentId) => need(await request(MAIN.id, 'POST', '/api/admin/org-units', { kind: 'department', parentId, code, name: { en: code, th: code } }), 201).unit.id;
  const away = await unit('rg-away', bus);
  const closed = await unit('rg-closed', bus);
  for (const [id, permissions] of [
    ['rg_helper', ['requests.own']],
    ['rg_other', ['requests.own']],
    ['rg_teach', ['requests.own', 'sign.requests']],
    ['rg_view', ['requests.own', 'records.view']],
    ['rg_registrar', ['requests.own', 'staff.requests', 'records.view', 'records.manage', 'records.approve']],
    ['rg_sensitive', ['requests.own', 'records.view', 'records.sensitive']],
  ]) need(await request(MAIN.id, 'POST', '/api/admin/roles', proved(MAIN.id, { id, name: { en: id, th: id }, permissions })), 201);

  need(await request(MAIN.id, 'POST', '/api/admin/roles', proved(MAIN.id, { id: 'rg_keeper', name: { en: 'rg_keeper', th: 'rg_keeper' }, permissions: ['requests.own', ...RECORD_RIGHTS] })), 201);
  await person(KEEPER, [['rg_keeper', top]], top);
  await person('rg-admin', [['admin', top], ['rg_helper', eng], ['rg_teach', eng]], eng);
  await person('rg-mover', [['admin', top], ['rg_view', eng], ['rg_registrar', closed]], eng);
  await person('rg-reg1', [['rg_registrar', eng]], eng);
  await person('rg-reg2', [['rg_registrar', eng]], eng);
  await person('rg-sens', [['rg_sensitive', eng]], eng);
  await person('rg-pupil', null, null);
  await person('rg-pupil2', null, null);
  await person('rg-away-pupil', [['student', away]], away, { faculty: BUS });
  await person('rg-bus-pupil', null, null, { faculty: BUS });
  need(await request(MAIN.id, 'POST', `/api/admin/org-units/${closed}`, proved(MAIN.id, { active: false })));
  return { top, eng, bus, away, closed };
}

async function recordsGuardHttpChecks({ check, root }) {
  let site;
  let units;
  await check('records guard http: a site with two admins who hold second roles, two registrars, a sensitive approver and students', async () => {
    site = await openSite(root);
    units = await setUp(site);
  });
  if (!units) {
    if (site) await site.stop();
    return;
  }
  const { request, signIn, proved, need, person, proofToken, ids } = site;
  const pupil = () => `/api/records/${encodeURIComponent(ids['rg-pupil'])}`;
  const decide = async (who, caseId, action, extra = {}) => {
    const seen = await request(MAIN.id, 'GET', `/api/workflow/cases/${caseId}`);
    return request(who, 'POST', `/api/workflow/cases/${caseId}/decide`, proved(who, { action, note: 'a reason', version: seen.data.case.version, ...extra }));
  };

  try {
    await check('records guard http: an admin with a second role cannot put any records right, records.view included, into a role they hold', async () => {
      const wrong = [];
      const roles = need(await request('rg-admin', 'GET', '/api/admin/roles')).roles;
      for (const roleId of ['rg_helper', 'rg_teach']) {
        const base = roles.find((r) => r.id === roleId).permissions;
        for (const right of RECORD_RIGHTS) {
          const res = await request('rg-admin', 'POST', `/api/admin/roles/${roleId}`, proved('rg-admin', { permissions: [...base, right] }));
          if (res.status !== 403 || res.data.error !== 'records_no_self_grant') wrong.push(`${roleId} +${right}: ${res.status}`);
          if (res.status === 200) need(await request(MAIN.id, 'POST', `/api/admin/roles/${roleId}`, proved(MAIN.id, { permissions: base })));
        }
      }
      const held = need(await request('rg-admin', 'GET', '/api/me')).permissions.filter((p) => p.startsWith('records.'));
      assert.deepEqual(wrong, []);
      assert.deepEqual(held, []);
      assert.equal((await request('rg-admin', 'GET', pupil())).status, 404);
    });

    await check('records guard http: an admin still gives records rights to other people, with proof and in the change history', async () => {
      const body = { permissions: ['requests.own', ...RECORD_RIGHTS] };
      assert.equal((await request('rg-admin', 'POST', '/api/admin/roles/rg_other', body)).data.error, 'proof_needed');
      need(await request('rg-admin', 'POST', '/api/admin/roles/rg_other', proved('rg-admin', body)));
      const url = `/api/admin/users/${ids['rg-pupil2']}/roles`;
      const give = { orgUnitId: units.eng, roles: [{ roleId: 'student', scopeUnitId: units.eng }, { roleId: 'rg_other', scopeUnitId: units.eng }] };
      assert.equal((await request('rg-admin', 'POST', url, give)).data.error, 'proof_needed');
      need(await request('rg-admin', 'POST', url, proved('rg-admin', give)));
      const actions = need(await request(MAIN.id, 'GET', '/api/admin/audit')).entries;
      assert.ok(actions.some((e) => e.action === 'role_updated' && e.name.startsWith('rg_other') && e.name.includes('records.sensitive')));
      assert.ok(actions.some((e) => e.action === 'user_roles_changed' && e.name.includes('rg-pupil2') && e.name.includes('rg_other')));
      need(await request('rg-admin', 'POST', url, proved('rg-admin', { orgUnitId: units.eng, roles: [{ roleId: 'student', scopeUnitId: units.eng }] })));
      await signIn('rg-pupil2');
    });

    await check('records guard http: a new account with a role that gives a records right needs the password again, whatever the role is called', async () => {
      const teacher = need(await request(MAIN.id, 'GET', '/api/admin/roles')).roles.find((r) => r.id === 'teacher').permissions;
      const waits = need(await request(MAIN.id, 'POST', '/api/admin/roles/teacher', proved(MAIN.id, { permissions: [...teacher, 'records.view'] })));
      await confirmGrants(request, KEEPER, site.passwords.get(KEEPER), { data: waits });
      const body = { studentId: 'rg-teacher', email: 'rg-teacher@example.org', name: 'Guard Teacher', faculty: ENG, role: 'teacher' };
      const res = await request(MAIN.id, 'POST', '/api/admin/users', body);
      need(await request(MAIN.id, 'POST', '/api/admin/roles/teacher', proved(MAIN.id, { permissions: teacher })));
      assert.equal(res.data.error, 'proof_needed');
    });

    await check('records guard http: the holder of a records right cannot widen its scope by moving or reopening units', async () => {
      const move = await request('rg-mover', 'POST', `/api/admin/org-units/${units.away}`, proved('rg-mover', { parentId: units.eng }));
      const reopen = await request('rg-mover', 'POST', `/api/admin/org-units/${units.closed}`, proved('rg-mover', { active: true }));
      const csv = `code,kind,parent_code,name_en,name_th\nrg-away,department,${need(await request(MAIN.id, 'GET', '/api/admin/org-units')).units.find((u) => u.id === units.eng).code},rg-away,rg-away\n`;
      const preview = await request('rg-mover', 'POST', '/api/imports/org-units/preview', Buffer.from(csv, 'utf8'), { 'X-File-Name': 'units.csv' });
      const imported = preview.data.token ? await request('rg-mover', 'POST', '/api/imports/org-units/commit', proved('rg-mover', { token: preview.data.token, skipInvalid: true })) : preview;
      const now = need(await request(MAIN.id, 'GET', '/api/admin/org-units')).units;
      assert.equal(move.data.error, 'records_no_self_grant', JSON.stringify(move.data));
      assert.equal(reopen.data.error, 'records_no_self_grant', JSON.stringify(reopen.data));
      assert.ok(!imported.data.updated, JSON.stringify(imported.data));
      assert.equal(now.find((u) => u.id === units.away).parentId, units.bus);
      assert.equal(now.find((u) => u.id === units.closed).active, false);
      assert.equal((await request('rg-mover', 'GET', `/api/records/${ids['rg-away-pupil']}`)).status, 404);
    });

    await check('records guard http: the holder of a records right cannot move an account into their scope, with the role editor or the account form', async () => {
      const url = `/api/admin/users/${ids['rg-bus-pupil']}`;
      const roles = await request('rg-mover', 'POST', `${url}/roles`, proved('rg-mover', { orgUnitId: units.eng, roles: [{ roleId: 'student', scopeUnitId: units.bus }] }));
      const form = await request('rg-mover', 'POST', url, proved('rg-mover', { faculty: ENG }));
      assert.equal(roles.data.error, 'records_no_self_grant', JSON.stringify(roles.data));
      assert.equal(form.data.error, 'records_no_self_grant', JSON.stringify(form.data));
      assert.equal((await request('rg-mover', 'GET', `/api/records/${ids['rg-bus-pupil']}`)).status, 404);
    });

    await check('records guard http: nobody makes themselves the advisor of a student through the advisors import', async () => {
      const csv = Buffer.from('student_id,advisor_id\nrg-pupil,rg-admin\n', 'utf8');
      const res = await request('rg-admin', 'POST', '/api/admin/timetable/import/advisors', csv, {
        'X-File-Name': 'advisors.csv', 'X-Scholaryx-Proof-Token': await proofToken('rg-admin', 'timetable_import'),
      });
      assert.equal(res.data.error, 'records_no_self_advisor', JSON.stringify(res.data));
      assert.equal((await request('rg-admin', 'GET', pupil())).status, 404);
    });

    await check('records guard http: an admin who writes themselves into the steps of every record type neither sees, lists, opens evidence, approves, returns nor rejects', async () => {
      const me = [{ kind: 'role', roleId: 'admin' }, { kind: 'permission', permission: 'workflow.manage' }];
      const steps = [{ id: 'mine', name: { en: 'Admins', th: 'ผู้ดูแล' }, approvers: me, mode: 'any', slaHours: 1, escalateTo: me[0], requireProof: false }];
      for (const type of RECORD_TYPES) need(await request('rg-admin', 'POST', `/api/admin/workflow/flows/${type}`, proved('rg-admin', { steps })));
      const made = [];
      const ask = async (group, values, extra = {}) => made.push(need(await request('rg-pupil', 'POST', '/api/records/me/changes', { group, values, ...extra })).change);
      await ask('personal', { mobile: '0899990001' });
      await ask('sensitive', { religion: 'islam' }, { consent: true });
      const file = need(await request('rg-pupil', 'POST', '/api/records/me/evidence', PDF, { 'X-File-Name': 'proof.pdf' })).evidence.id;
      await ask('father', { 'father.name': { th: 'บิดา ทดสอบ', en: 'Father Test' } }, { evidenceFileId: file });
      made.push(need(await request('rg-reg1', 'POST', `${pupil()}/registry`, proved('rg-reg1', { values: { level: 'master' } }))).change);
      const sheet = Buffer.from('student_id,admission_year\nrg-pupil,2567\n', 'utf8');
      const token = need(await request('rg-reg1', 'POST', '/api/imports/student-records/preview', sheet, { 'X-File-Name': 'records.csv' })).token;
      const batch = need(await request('rg-reg1', 'POST', '/api/imports/student-records/commit', proved('rg-reg1', { token })));
      const cases = [...made.map((c) => c.caseId), batch.caseId];
      const seenTypes = [];
      const wrong = [];
      const IDS = [
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
        /\b(?:WF|SCX)-[0-9A-F]{8}\b/g,
        /\b[0-9a-f]{16,}\b/gi,
        /\b[a-z]{1,6}_[A-Za-z0-9_-]{12,}/g,
        /"version":"[A-Za-z0-9_-]*"/g,
      ];
      const shows2567 = (text) => IDS.reduce((t, re) => t.replace(re, ' '), String(text)).match(/(?<![0-9])2567(?![0-9])/) !== null;
      assert.ok(shows2567('{"admission":"2567-05-01"}') && shows2567('{"year":2567}') && shows2567('-2567-') && shows2567('ปี 2567'));
      assert.ok(!shows2567('{"id":"0a2567ff-1b2c-4d5e-8f90-123456789abc","reference":"WF-AB2567CD","file":"9f2567aa00bb11cc22dd33ee44ff5566","case":"wf_Ab2567-xY_1234zz","version":"Q2567-_abc","size":125678}'));
      const leaks = (what, res) => {
        for (const value of ['899990001', 'islam', 'Father Test', 'master', 'other.disability', 'father.name', 'religion', 'mobile', 'admission.year']) if (res.text.includes(value)) wrong.push(`${what} shows ${value}`);
        if (shows2567(res.text)) wrong.push(`${what} shows 2567`);
      };
      const refused = (what, res, allowed = [403, 404]) => {
        if (!allowed.includes(res.status)) wrong.push(`${what}: ${res.status}`);
        leaks(what, res);
      };
      refused('record', await request('rg-admin', 'GET', pupil()));
      refused('history', await request('rg-admin', 'GET', `${pupil()}/history`));
      refused('quality', await request('rg-admin', 'GET', '/api/records/quality'));
      refused('registry', await request('rg-admin', 'POST', `${pupil()}/registry`, proved('rg-admin', { values: { level: 'doctoral' } })));
      refused('export', await request('rg-admin', 'GET', '/api/imports/student-records/export'));
      refused('import', await request('rg-admin', 'POST', '/api/imports/student-records/preview', sheet, { 'X-File-Name': 'records.csv' }));
      for (const c of made) {
        refused(`change ${c.group}`, await request('rg-admin', 'GET', `/api/records/changes/${c.id}`));
        refused(`evidence ${c.group}`, await request('rg-admin', 'GET', `/api/records/changes/${c.id}/evidence`));
      }
      for (const id of cases) {
        const view = await request('rg-admin', 'GET', `/api/workflow/cases/${id}`);
        seenTypes.push(view.data.case.type);
        leaks(`case ${id}`, view);
        if (view.data.case.can.decide || view.data.case.can.actions.length || view.data.case.steps.some((s) => s.assignees.length)) wrong.push(`${view.data.case.type}: an admin is an approver`);
        for (const action of ['approve', 'return', 'reject']) refused(`${view.data.case.type} ${action}`, await decide('rg-admin', id, action), [400, 403, 404]);
        const bulk = await request('rg-admin', 'POST', '/api/workflow/bulk', proved('rg-admin', { items: [{ id, version: view.data.case.version }] }));
        if (bulk.data.approved) wrong.push(`${view.data.case.type}: approved in bulk`);
        if (need(await request(MAIN.id, 'GET', `/api/workflow/cases/${id}`)).case.status !== 'pending') wrong.push(`${view.data.case.type}: decided`);
      }
      const inbox = await request('rg-admin', 'GET', '/api/workflow/inbox?limit=50');
      if (inbox.data.items.some((i) => i.type.startsWith('record.'))) wrong.push('inbox lists record cases');
      for (const type of RECORD_TYPES) need(await request('rg-admin', 'POST', `/api/admin/workflow/flows/${type}`, proved('rg-admin', { reset: true })));
      assert.deepEqual([...new Set(seenTypes)].sort(), [...RECORD_TYPES].sort());
      assert.deepEqual(wrong, []);
    });

    await check('records guard http: a delegation from a registrar gives an admin no sight of records and no approval', async () => {
      const change = need(await request('rg-pupil2', 'POST', '/api/records/me/changes', { group: 'other', values: { 'other.interests': 'DELEGATED-VALUE' } })).change;
      const handed = need(await request('rg-reg1', 'POST', '/api/me/delegations', proved('rg-reg1', { to: 'rg-admin', endsAt: new Date(Date.now() + 864e5).toISOString() })), 400);
      assert.equal(handed.fields.to, 'no_shared_duty', 'refused at once: an admin has no such duty');
      const wrong = [];
      for (const action of ['approve', 'reject', 'return']) {
        const res = await decide('rg-admin', change.caseId, action);
        if (res.status !== 403 && res.status !== 404) wrong.push(`${action}: ${res.status}`);
      }
      const inbox = need(await request('rg-admin', 'GET', '/api/workflow/inbox?limit=50'));
      if (inbox.items.some((i) => i.id === change.caseId)) wrong.push('inbox');
      if ((await request('rg-admin', 'GET', `/api/records/changes/${change.id}`)).status !== 404) wrong.push('change');
      if ((await request('rg-admin', 'GET', `/api/workflow/cases/${change.caseId}`)).text.includes('other.interests')) wrong.push('case');
      assert.deepEqual(wrong, []);
    });

    await check('records guard http: an approver who lost the right no longer sees, decides or is offered the change', async () => {
      const change = need(await request('rg-pupil2', 'POST', '/api/records/me/changes', { group: 'guardian', values: { 'guardian.phone': '0877770002' } })).change;
      assert.equal((await request('rg-reg2', 'GET', `/api/records/changes/${change.id}`)).status, 200);
      need(await request(MAIN.id, 'POST', `/api/admin/users/${ids['rg-reg2']}/roles`, proved(MAIN.id, { orgUnitId: units.eng, roles: [{ roleId: 'teacher', scopeUnitId: units.eng }] })));
      await signIn('rg-reg2');
      assert.equal((await request('rg-reg2', 'GET', `/api/records/changes/${change.id}`)).status, 404);
      assert.equal((await request('rg-reg2', 'GET', `/api/workflow/cases/${change.caseId}`)).status, 404);
      assert.ok([403, 404].includes((await decide('rg-reg2', change.caseId, 'approve')).status));
      assert.ok(!need(await request('rg-reg2', 'GET', '/api/workflow/inbox?limit=50')).items.some((i) => i.id === change.caseId));
      need(await decide('rg-reg1', change.caseId, 'approve'));
    });

    await check('records guard http: a student cannot withdraw the registrar\'s edit of their record, on either route', async () => {
      const change = need(await request('rg-reg1', 'POST', `/api/records/${ids['rg-pupil2']}/registry`, proved('rg-reg1', { values: { status: 'suspended' } }))).change;
      assert.equal((await request('rg-pupil2', 'POST', `/api/records/changes/${change.id}/withdraw`, {})).status, 404);
      const seen = need(await request('rg-pupil2', 'GET', `/api/workflow/cases/${change.caseId}`)).case;
      assert.equal(seen.can.cancel, false);
      assert.equal((await request('rg-pupil2', 'POST', `/api/workflow/cases/${change.caseId}/cancel`, {})).status, 403);
      assert.equal(need(await request('rg-pupil2', 'GET', '/api/records/me')).pending.some((p) => p.id === change.id), true);
    });

    await check('records guard http: a waiting change follows the student to another faculty, also when a step is decided, and another type keeps its unit', async () => {
      await person('rg-old', [['rg_registrar', units.eng]], units.eng);
      await person('rg-new', [['rg_registrar', units.bus]], units.bus, { faculty: BUS });
      await person('rg-traveller', null, null);
      const name = { en: 'Registrar', th: 'งานทะเบียน' };
      const steps = ['first', 'second'].map((id) => ({ id, name, approvers: [{ kind: 'permission', permission: 'records.approve' }], mode: 'any', requireProof: false }));
      need(await request(MAIN.id, 'POST', '/api/admin/workflow/flows/record.change', proved(MAIN.id, { steps })));
      const change = need(await request('rg-traveller', 'POST', '/api/records/me/changes', { group: 'other', values: { 'other.interests': 'travel' } })).change;
      need(await decide('rg-old', change.caseId, 'approve'));
      assert.equal((await request('rg-traveller', 'POST', `/api/records/changes/${change.id}/withdraw`, {})).data.error, 'already_decided');
      assert.equal((await request('rg-new', 'GET', `/api/workflow/cases/${change.caseId}`)).status, 404);
      need(await request(MAIN.id, 'POST', `/api/admin/users/${ids['rg-traveller']}`, proved(MAIN.id, { faculty: BUS })));
      const listed = need(await request('rg-new', 'GET', '/api/workflow/inbox?limit=50')).items.map((i) => i.id);
      assert.ok(listed.includes(change.caseId), 'the new faculty is asked at once');
      assert.equal((await request('rg-reg1', 'GET', `/api/workflow/cases/${change.caseId}`)).status, 404, 'the old faculty no longer');
      assert.ok(!need(await request('rg-reg1', 'GET', '/api/workflow/inbox?limit=50')).items.some((i) => i.id === change.caseId));
      const done = need(await decide('rg-new', change.caseId, 'approve')).case;
      assert.equal(done.status, 'approved');
      assert.equal(need(await request('rg-new', 'GET', `/api/records/${ids['rg-traveller']}`)).record['other.interests'], 'travel');
      need(await request(MAIN.id, 'POST', '/api/admin/workflow/flows/record.change', proved(MAIN.id, { reset: true })));
    });

    await check('records guard http: a move in the role editor re-routes at once, ends the sessions and names both units in the change history', async () => {
      await person('rg-switch', null, null);
      const change = need(await request('rg-switch', 'POST', '/api/records/me/changes', { group: 'other', values: { 'other.interests': 'switch' } })).change;
      const body = { orgUnitId: units.bus, roles: [{ roleId: 'student', scopeUnitId: units.eng }] };
      need(await request(MAIN.id, 'POST', `/api/admin/users/${ids['rg-switch']}/roles`, proved(MAIN.id, body)));
      assert.ok(need(await request('rg-new', 'GET', '/api/workflow/inbox?limit=50')).items.some((i) => i.id === change.caseId));
      assert.equal((await request('rg-switch', 'GET', '/api/me')).status, 401);
      const unitCodes = new Map(need(await request(MAIN.id, 'GET', '/api/admin/org-units')).units.map((u) => [u.id, u.code]));
      const entries = need(await request(MAIN.id, 'GET', '/api/admin/audit')).entries;
      const entry = entries.find((e) => e.action === 'user_roles_changed' && e.name.startsWith('rg-switch:'));
      assert.ok(entry && entry.name.endsWith(`unit ${unitCodes.get(units.eng)} → ${unitCodes.get(units.bus)}`), entry && entry.name);
    });

    await check('records guard http: a waiting change follows its department to another faculty when the case is opened', async () => {
      const moving = need(await request(MAIN.id, 'POST', '/api/admin/org-units', { kind: 'department', parentId: units.eng, code: 'rg-moving', name: { en: 'Moving', th: 'ย้าย' } }), 201).unit.id;
      await person('rg-resident', [['student', moving]], moving);
      const change = need(await request('rg-resident', 'POST', '/api/records/me/changes', { group: 'other', values: { 'other.interests': 'moving' } })).change;
      assert.equal((await request('rg-new', 'GET', `/api/workflow/cases/${change.caseId}`)).status, 404);
      const moved = need(await request(MAIN.id, 'POST', `/api/admin/org-units/${moving}`, proved(MAIN.id, { parentId: units.bus })));
      assert.equal((await request('rg-new', 'GET', `/api/workflow/cases/${change.caseId}`)).status, 404, 'the move waits for a confirmation, as it brings students into the reach of record holders');
      await confirmGrants(request, KEEPER, site.passwords.get(KEEPER), { data: moved });
      assert.equal((await request('rg-new', 'GET', `/api/workflow/cases/${change.caseId}`)).status, 200);
      assert.ok(need(await request('rg-new', 'GET', '/api/workflow/inbox?limit=50')).items.some((i) => i.id === change.caseId));
      assert.equal(need(await decide('rg-new', change.caseId, 'approve')).case.status, 'approved');
    });

    await check('records guard http: every answer about a record forbids caching', async () => {
      for (const [who, url] of [['rg-pupil', '/api/records/me'], ['rg-pupil', '/api/records/me/changes'], ['rg-reg1', pupil()], ['rg-reg1', `${pupil()}/history`], ['rg-admin', pupil()]]) {
        assert.match(String((await request(who, 'GET', url)).headers['cache-control']), /no-store/, url);
      }
    });
  } finally {
    await site.stop();
  }
}

module.exports = { recordsGuardHttpChecks };
