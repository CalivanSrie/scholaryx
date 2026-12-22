'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { world, refused, pdf } = require('./records');

const read = (root, ...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const logicOf = (root) => import(`data:text/javascript;base64,${Buffer.from(read(root, 'public', 'js', 'components', 'record', 'logic.js')).toString('base64')}#${Math.random()}`);

async function recordFixChecks({ check, root }) {
  const F = require('../../server/lib/records/fields');
  const geo = require('../../server/lib/geo');
  const said = [];
  const consoleWas = { log: console.log, warn: console.warn, error: console.error };
  const quiet = async (fn) => {
    for (const k of Object.keys(consoleWas)) console[k] = (...parts) => said.push(parts.map(String).join(' '));
    try {
      return await fn();
    } finally {
      Object.assign(console, consoleWas);
    }
  };
  const w = await world(root);
  const { db, records, engine, access, units } = w;
  const at = (roleId, scopeUnitId) => ({ roleId, scopeUnitId });
  async function person(label, roles, home, extra = {}) {
    const id = `fix${crypto.randomBytes(4).toString('hex')}`;
    const made = await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles });
    if (Object.keys(extra).length) await db.updateUser(made.id, extra);
    await require('../lib/grant-keeper').confirmHolders(db, made.id);
    await access.reload(db);
    return db.findUserById(made.id);
  }
  const decide = async (who, caseId, action, note = 'a reason') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await db.findUserById(who.id), { action, version: c.version, note }, { prove: async () => {} });
  };
  const fresh = (s) => db.findUserById(s.id);
  const valuesOf = async (s) => (await records.readRecord(await fresh(s))).values;
  const year = new Date().getUTCFullYear();

  try {
    await db.createRole({ id: 'fix_all', name: { en: 'All records', th: 'ระเบียนทั้งหมด' }, permissions: ['records.view', 'records.manage', 'records.approve', 'records.sensitive', 'records.income'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    await access.reload(db);
    const maker = await person('Fix Maker', [at('fix_all', units.campus.id)], units.campus.id);
    const judge = await person('Fix Judge', [at('fix_all', units.campus.id)], units.campus.id);
    const pupil = (label = 'Fix Pupil') => person(label, [at('student', units.dept.id)], units.dept.id);

    await check('records fixes: only sensitive fields sit under the consent box; incomes are outside it and still income-restricted', async () => {
      const L = await logicOf(root);
      const split = L.consentSplit(F.registryView());
      assert.deepEqual(split.consent.sort(), ['bloodGroup', 'other.disability', 'religion']);
      for (const key of ['father.income', 'mother.income', 'guardian.income']) assert.ok(split.plain.includes(key), key);
      const registry = F.registryView();
      for (const key of ['father.income', 'mother.income', 'guardian.income']) assert.equal(registry.find((f) => f.key === key).cls, 'income');
      const consentKeys = split.consent;
      assert.equal(L.bucketNeedsConsent({ group: 'sensitive', values: { 'father.income': 'lt10k' } }, consentKeys, { sensitive: false }), false, 'income alone needs no consent');
      assert.equal(L.bucketNeedsConsent({ group: 'sensitive', values: { religion: 'islam' } }, consentKeys, { sensitive: false }), true);
      assert.equal(L.bucketNeedsConsent({ group: 'sensitive', values: { religion: 'islam' } }, consentKeys, { sensitive: true }), false);
      const text = read(root, 'public', 'js', 'components', 'record', 'editor.js');
      assert.ok(/f\.sensitive/.test(text) || /consentSplit/.test(text), 'the editor puts only sensitive fields under the box');
    });

    await check('records fixes: a name change touches the account name only through the language keys in the change, and keeps the record in step', () => quiet(async () => {
      const ev = async (s) => (await records.saveEvidence(s, pdf())).evidence.id;
      const stale = await pupil('Stale English');
      await db.updateUser(stale.id, { name: 'Renamed Elsewhere' });
      const a = (await records.submit(await fresh(stale), { group: 'education', values: { 'name.th': 'ชื่อไทยใหม่' }, evidenceFileId: await ev(stale) })).change;
      await decide(judge, a.caseId, 'approve');
      assert.equal((await fresh(stale)).name, 'Renamed Elsewhere', 'a Thai-name change leaves an English account name alone');
      const values = await valuesOf(stale);
      assert.equal(values['name.th'], 'ชื่อไทยใหม่');
      assert.equal(values['name.en'], 'Renamed Elsewhere', 'the record follows the account name changed elsewhere');

      const thai = await pupil('ชื่อเดิม ทดสอบ');
      const b = (await records.submit(await fresh(thai), { group: 'education', values: { 'name.en': 'English Only' }, evidenceFileId: await ev(thai) })).change;
      await decide(judge, b.caseId, 'approve');
      assert.equal((await fresh(thai)).name, 'ชื่อเดิม ทดสอบ', 'an English-name change leaves a Thai account name alone');

      const same = await pupil('Same Language');
      const c = (await records.submit(await fresh(same), { group: 'education', values: { 'name.en': 'Same Language Two' }, evidenceFileId: await ev(same) })).change;
      await decide(judge, c.caseId, 'approve');
      assert.equal((await fresh(same)).name, 'Same Language Two');
    }));

    await check('records fixes: Buddhist-era years are refused in dates and in the admission year; no date is further than next year', () => {
      const date = F.BY_KEY.get('admission.date');
      const born = F.BY_KEY.get('birth.date');
      assert.equal(F.cleanValue(date, `${year}-06-01`), `${year}-06-01`);
      assert.equal(F.cleanValue(date, `${year + 1}-06-01`), `${year + 1}-06-01`);
      for (const bad of ['2567-06-01', `${year + 2}-01-01`, '2543-01-01']) assert.throws(() => F.cleanValue(date, bad), (e) => e.code === 'invalid', bad);
      assert.throws(() => F.cleanValue(born, '2543-01-01'), (e) => e.code === 'invalid');
      assert.equal(F.cleanValue(born, '2001-02-03'), '2001-02-03');
      const y = F.BY_KEY.get('admission.year');
      assert.equal(F.cleanValue(y, 2022), 2022);
      assert.equal(F.cleanValue(y, year + 1), year + 1);
      for (const bad of [2565, 3000, year + 2, 1800, 1949]) assert.throws(() => F.cleanValue(y, bad), (e) => e.code === 'invalid', String(bad));
    });

    await check('records fixes: "+66 0812345678" is +66812345678; other numbers stay as they are', async () => {
      const mobile = F.BY_KEY.get('mobile');
      for (const [given, want] of [['+66 0812345678', '+66812345678'], ['+660812345678', '+66812345678'], ['0812345678', '+66812345678'], ['+66 81 234 5678', '+66812345678'], ['+44 7911 123456', '+447911123456']]) {
        assert.equal(F.cleanValue(mobile, given), want, given);
      }
      assert.throws(() => F.cleanValue(mobile, '12345'), (e) => e.code === 'invalid');
      const L = await logicOf(root);
      assert.equal(L.normalPhone('+66 0812345678'), '+66812345678');
      assert.equal(L.normalPhone('0812345678'), '+66812345678');
      assert.equal(L.shownPhone('+66812345678'), '+66 812 345 678');
      assert.equal(L.shownPhone('+660812345678'), '+66 812 345 678', 'an old value with the extra 0 shows right');
      assert.equal(L.shownPhone('+447911123456'), '+447911123456', 'a country without a table entry shows as stored');
      const table = records.listsView().phoneCountries;
      assert.equal(L.shownPhone('+447911123456', table), '+44 791 112 3456');
      assert.equal(L.normalPhone('07911 123456', '44'), '+447911123456', 'the trunk 0 is dropped');
      assert.equal(L.normalPhone('+81 90 1234 5678', '66'), '+819012345678', 'a number typed with + keeps its own country');
      assert.deepEqual(L.splitPhone('+819012345678', table), { iso: 'JP', national: '9012345678', dial: '81' });
      assert.deepEqual(L.splitPhone('+66812345678', table), { iso: 'TH', national: '812345678', dial: '66' });
      assert.equal(L.phoneProblem('+819012345678', table), '');
      assert.equal(L.phoneProblem('+8190', table), 'invalid');
      assert.equal(L.phoneProblem(null, table), '');
    });

    await check('records fixes: an address abroad takes a free postcode; an address in Thailand still needs five digits', () => {
      const postcode = F.BY_KEY.get('current.postcode');
      assert.equal(F.cleanValue(postcode, 'SW1A 1AA'), 'SW1A 1AA');
      assert.equal(F.cleanValue(postcode, '10200'), '10200');
      assert.throws(() => F.cleanValue(postcode, 'a;b'), (e) => e.code === 'invalid');
      assert.throws(() => F.cleanValue(postcode, 'x'.repeat(17)), (e) => e.code === 'too_long' || e.code === 'invalid');
      const abroad = { 'current.province': { abroad: true, typed: 'London' }, 'current.postcode': 'SW1A 1AA' };
      assert.doesNotThrow(() => F.checkAddresses(abroad));
      const p = geo.provinces()[0].id;
      assert.throws(() => F.checkAddresses({ 'current.province': p, 'current.postcode': 'SW1A 1AA' }), (e) => e.code === 'invalid' && e.field === 'current.postcode');
      assert.doesNotThrow(() => F.checkAddresses({ 'current.province': p, 'current.postcode': '10200' }));
    });

    await check('records fixes: phone numbers are international E.164 with a length table per country; old Thai numbers still work', () => {
      const mobile = F.BY_KEY.get('mobile');
      for (const [given, want] of [['+81 90 1234 5678', '+819012345678'], ['+44 (0)7911 123456', null], ['+1 415 555 0132', '+14155550132'], ['+999 1234567', '+9991234567'], ['+66812345678', '+66812345678']]) {
        if (want) assert.equal(F.cleanValue(mobile, given), want, given);
        else assert.throws(() => F.cleanValue(mobile, given), (e) => e.code === 'invalid', given);
      }
      for (const bad of ['+81 90 12', '+66 123', '+1 415', '+0 123456', '+']) assert.throws(() => F.cleanValue(mobile, bad), (e) => e.code === 'invalid', bad);
      const home = F.BY_KEY.get('registered.phone');
      assert.equal(F.cleanValue(home, '02 123 4567'), '+66021234567'.replace('+660', '+66'));
      const view = records.listsView();
      assert.equal(view.defaultCountry, 'TH');
      assert.ok(view.phoneCountries.some((c) => c.key === 'TH' && c.dial === '66' && c.min === 8 && c.max === 9));
      assert.ok(view.phoneCountries.every((c) => c.name.en && c.name.th));
    });

    await check('records fixes: an address has a country first; the Thai places only for Thailand, free international fields for any other country; old abroad values still read', () => {
      const p = geo.provinces()[0].id;
      const jp = { 'current.country': 'JP', 'current.line1': '1-2-3 Chiyoda', 'current.city': 'Tokyo', 'current.region': 'Tokyo', 'current.postcode': '100-0001' };
      assert.doesNotThrow(() => F.checkAddresses(jp));
      assert.throws(() => F.checkAddresses({ ...jp, 'current.province': p }), (e) => e.code === 'mixed_abroad');
      assert.throws(() => F.checkAddresses({ ...jp, 'current.number': '12' }), (e) => e.code === 'mixed_abroad');
      assert.throws(() => F.checkAddresses({ 'current.country': 'TH', 'current.city': 'Tokyo' }), (e) => e.code === 'mixed_abroad');
      assert.throws(() => F.checkAddresses({ 'current.city': 'Tokyo' }), (e) => e.code === 'required' && e.field === 'current.country');
      assert.doesNotThrow(() => F.checkAddresses({ 'current.country': 'TH', 'current.province': p, 'current.postcode': '10200' }));
      assert.doesNotThrow(() => F.checkAddresses({ 'current.province': { abroad: true, typed: 'Old Tokyo' } }), 'the old shape is still readable');
      assert.equal(F.foreignAddress({ 'current.country': 'JP' }, 'current'), true);
      assert.equal(F.foreignAddress({ 'current.country': 'TH' }, 'current'), false);
      assert.equal(F.foreignAddress({ 'current.province': { abroad: true, typed: 'x' } }, 'current'), true);
      assert.equal(F.cleanValue(F.BY_KEY.get('current.country'), 'JP'), 'JP');
      assert.throws(() => F.cleanValue(F.BY_KEY.get('current.country'), 'ZZ'), (e) => e.code === 'invalid');
      assert.equal(F.FIELDS.findIndex((f) => f.key === 'registered.country'), F.FIELDS.findIndex((f) => f.group === 'registered'), 'the country comes first');
    });

    await check('records fixes: occupation follows ISCO-08 and nationality takes "other, type it"; the old occupation values stay readable', () => {
      const occ = F.BY_KEY.get('father.occupation');
      assert.equal(F.cleanValue(occ, 'isco2'), 'isco2');
      assert.deepEqual(F.cleanValue(occ, { other: 'Monk' }), { other: 'Monk' });
      assert.throws(() => F.cleanValue(occ, 'farmer'), (e) => e.code === 'invalid');
      assert.deepEqual(F.cleanValue(F.BY_KEY.get('nationality'), { other: 'Stateless' }), { other: 'Stateless' });
      const view = records.listsView();
      assert.ok(view.retired.occupation.some((x) => x.key === 'farmer' && x.name.en && x.name.th));
      assert.ok(view.otherAllowed.includes('nationality'));
    });

    await check('records fixes: a stored value that is no longer in an edited list is kept as an option and a field the person did not touch is never sent', async () => {
      const L = await logicOf(root);
      assert.equal(L.unknownChoice([{ key: 'a' }], 'gone'), 'gone');
      assert.equal(L.unknownChoice([{ key: 'a' }], 'a'), null);
      assert.equal(L.unknownChoice([{ key: 'a' }], ''), null);
      assert.equal(L.unknownChoice([{ key: 'a' }], { other: 'x' }), null);
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      const input = (key, value) => ({ keys: [key], get: () => ({ [key]: value }) });
      const inputs = [input('level', null), input('status', 'leave')];
      assert.deepEqual(L.changedPairs(inputs, { level: 'gone', status: 'studying' }, same, new Set()), []);
      assert.deepEqual(L.changedPairs(inputs, { level: 'gone', status: 'studying' }, same, new Set([inputs[1]])), [['status', 'leave']]);
      assert.match(read(root, 'public', 'js', 'components', 'record', 'editor.js'), /changedPairs/);
    });

    await check('records fixes: a group is locked by the kind and group of the waiting request, as the server does', async () => {
      const L = await logicOf(root);
      const groups = [{ id: 'personal' }, { id: 'education' }, { id: 'sensitive' }];
      const pending = (kind, group) => [{ kind, group }];
      assert.deepEqual([...L.lockedGroups({ pending: pending('change', 'personal'), own: true, groups })], ['personal']);
      assert.deepEqual([...L.lockedGroups({ pending: pending('registry', 'sensitive'), own: true, groups })], [], 'a registrar request does not lock the student');
      assert.deepEqual([...L.lockedGroups({ pending: pending('import', 'import'), own: true, groups })], []);
      assert.deepEqual([...L.lockedGroups({ pending: pending('registry', 'registry'), own: false, groups })].sort(), ['education', 'personal']);
      assert.deepEqual([...L.lockedGroups({ pending: pending('registry', 'sensitive'), own: false, groups })], ['sensitive']);
      assert.deepEqual([...L.lockedGroups({ pending: pending('change', 'personal'), own: false, groups })], []);
      const s = await pupil('Kind Pupil');
      await records.submit(await fresh(s), { group: 'other', values: { 'other.interests': 'chess' } });
      const seen = await records.view(await fresh(s), await fresh(s));
      assert.equal(seen.pending[0].kind, 'change');
    });

    await check('records fixes: after a partly sent review the groups already sent are not sent again', async () => {
      const L = await logicOf(root);
      const changes = [{ group: 'personal' }, { group: 'other' }];
      assert.deepEqual(L.unsentChanges(changes, new Set(['personal'])).map((c) => c.group), ['other']);
      assert.deepEqual(L.unsentChanges(changes, new Set()).map((c) => c.group), ['personal', 'other']);
      const text = read(root, 'public', 'js', 'pages', 'record.js');
      assert.match(text, /unsentChanges/);
    });

    await check('records fixes: an import case is paged to its real total', async () => {
      const L = await logicOf(root);
      const all = Array.from({ length: 1234 }, (_, i) => ({ n: i }));
      const calls = [];
      const page = async (offset) => {
        calls.push(offset);
        return { rows: all.slice(offset, offset + 500), rowsTotal: all.length };
      };
      const first = { rows: all.slice(0, 500), rowsTotal: 1234 };
      const rows = await L.loadAllRows(first, page);
      assert.equal(rows.length, 1234);
      assert.deepEqual(calls, [500, 1000]);
      assert.equal(L.rowsTotalOf({ rows: first.rows, rowsTotal: 1234 }), 1235, 'the case itself and the other rows');
      assert.equal(L.rowsTotalOf({}), 1);
      assert.equal((await L.loadAllRows({ rows: [{ n: 0 }], rowsTotal: 9 }, async () => ({ rows: [] }))).length, 1, 'an empty page ends the loop');
    });

    await check('records fixes: an import case lists every row with the first page offset, and the rows beyond 500 can be fetched', () => quiet(async () => {
      const students = [];
      for (let i = 0; i < 3; i += 1) students.push(await pupil(`Row Pupil ${i}`));
      const out = await records.importBatch(maker, students.map((student) => ({ student, values: { 'other.interests': 'x' }, resultsAsOf: null })));
      const first = (await db.listRecordChanges({ caseId: out.caseId, limit: 10 }))[0];
      const view = await records.changeView(judge, first.id, { offset: 0 });
      assert.equal(view.rowsTotal, 2);
      assert.equal((await records.changeView(judge, first.id, { offset: 1 })).rows.length, 1);
    }));

    await check('records fixes: a diff row of an address or a curriculum carries the related values and labels', () => quiet(async () => {
      const [p] = geo.provinces();
      const d = geo.districtsOf(p.id)[0];
      const sd = geo.subdistrictsOf(d.id)[0];
      const sd2 = geo.subdistrictsOf(d.id)[1] || sd;
      const s = await pupil('Diff Pupil');
      const first = await records.registry(maker, s, { 'registered.province': p.id, 'registered.district': d.id, 'registered.subdistrict': sd.id });
      await decide(judge, first.change.caseId, 'approve');
      const next = (await records.registry(maker, s, { 'registered.subdistrict': sd2.id })).change;
      const open = await records.changeView(judge, next.id);
      assert.deepEqual(open.change.fields, ['registered.subdistrict']);
      assert.equal(open.after['registered.district'], d.id, 'the district is there for the name of the subdistrict');
      assert.equal(open.after['registered.province'], p.id);
      assert.equal(open.before['registered.district'], d.id);
      await decide(judge, next.caseId, 'approve');
      const closed = await records.changeView(judge, next.id);
      assert.equal(closed.before['registered.district'], d.id, 'closed requests keep them too');
      assert.equal(closed.before['registered.subdistrict'], sd.id);
      await db.saveCurriculum({ id: 'fixcur1', code: 'FIX-1', unitId: units.dept.id, name: { en: 'Fix Programme', th: 'หลักสูตรทดสอบ' }, degree: {}, year: 2022, totalCredits: 120, categories: [], courses: [], active: true });
      const cur = (await records.registry(maker, s, { curriculumId: 'fixcur1' })).change;
      const row = await records.changeView(judge, cur.id);
      assert.equal(row.labels.after.curriculumId.en, 'Fix Programme');
      assert.equal(row.labels.after.curriculumId.th, 'หลักสูตรทดสอบ');
    }));

    await check('records fixes: every refusal the record pages can meet has words', () => {
      const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
      const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));
      for (const code of ['approval_unavailable', 'staff_only', 'not_your_step', 'not_owner']) {
        assert.ok(en[`error.code.${code}`] && th[`error.code.${code}`], code);
      }
      assert.ok(en['recpage.fieldError.consent_required'] && th['recpage.fieldError.consent_required']);
      assert.match(read(root, 'public', 'js', 'components', 'record', 'inputs.js'), /'consent_required'/);
    });

    await check('records fixes: an email confirmation left for 48 hours is closed when the record is viewed, and the group is free again', () => quiet(async () => {
      const s = await pupil('Mail Pupil');
      const change = (await records.submit(await fresh(s), { group: 'personal', values: { 'email.personal': 'late@example.org' } })).change;
      assert.equal(change.awaiting, 'email');
      const row = await db.getRecordChange(change.id);
      const inner = records.unseal(row.sealed);
      await db.updateRecordChange(change.id, { sealed: records.seal({ ...inner, confirm: { ...inner.confirm, expires: Date.now() - 1000 } }) });
      const seen = await records.view(await fresh(s), await fresh(s));
      assert.deepEqual(seen.pending, []);
      assert.equal((await db.getRecordChange(change.id)).status, 'withdrawn');
      const again = (await records.submit(await fresh(s), { group: 'personal', values: { 'email.personal': 'later@example.org' } })).change;
      assert.equal(again.status, 'pending');
    }));

    await check('records fixes: import cells for dates take "-" to clear a date, and results-as-of is a real recent date', () => quiet(async () => {
      const imports = require('../../server/lib/imports');
      require('../../server/lib/records/imports');
      const type = imports.getType('student-records');
      const column = type.columns.find((c) => c.key === 'birth_date');
      assert.equal(column.type, 'text', 'a "-" cannot pass a date cell');
      const s = await pupil('Import Pupil');
      const ctx = { db, settings: w.settings, access, auth: { listSessions: () => [] }, user: maker, req: { headers: {} }, state: {} };
      await type.prepare(ctx);
      const ok = await type.parseRow({ student_id: s.studentId, birth_date: '-' }, ctx);
      assert.deepEqual(ok.errors, undefined);
      const bad = await type.parseRow({ student_id: s.studentId, birth_date: '2567-06-01' }, ctx);
      assert.equal(bad.errors[0].code, 'invalid');
      const old = await type.parseRow({ student_id: s.studentId, gpax: '3.2', results_as_of: '2567-06-01' }, ctx);
      assert.equal(old.errors[0].column, 'results_as_of');
      const fine = await type.parseRow({ student_id: s.studentId, gpax: '3.2', results_as_of: '2026-06-01' }, ctx);
      assert.equal(fine.errors, undefined);
    }));

    await check('records fixes: the admission year is stored as a Gregorian year and read and written in the academic year era by import and export', () => quiet(async () => {
      const imports = require('../../server/lib/imports');
      require('../../server/lib/records/imports');
      const type = imports.getType('student-records');
      const s = await pupil('Year Pupil');
      const ctx = { db, settings: w.settings, access, auth: { listSessions: () => [] }, user: maker, req: { headers: {} }, state: {} };
      await type.prepare(ctx);
      const be = await type.parseRow({ student_id: s.studentId, admission_year: '2565' }, ctx);
      assert.equal(records.unseal(be.value.sealed).values['admission.year'], 2022, 'a Buddhist-era cell is stored as Gregorian');
      const ce = await type.parseRow({ student_id: s.studentId, admission_year: '2022' }, ctx);
      assert.equal(records.unseal(ce.value.sealed).values['admission.year'], 2022);
      const lists = records.listsView();
      assert.equal(lists.yearEra, 'BE');
      const L = await logicOf(root);
      assert.equal(L.yearToShown(2022, 'BE'), '2565');
      assert.equal(L.yearToShown(2022, 'CE'), '2022');
      assert.equal(L.yearFromShown('2565', 'BE'), 2022);
      assert.equal(L.yearFromShown('2022', 'CE'), 2022);
      assert.equal(L.yearFromShown('20', 'BE'), null);
    }));

    await check('records fixes: the settable lists can hide items; a hidden item leaves the lists and cannot be picked, a used one is never deleted', () => quiet(async () => {
      const lists = require('../../server/lib/records/lists');
      const value = lists.readList({ list: 'admissionMethod', items: [{ key: 'quota', hidden: true, name: { en: 'Quota', th: 'โควตา' } }, { key: 'scholarship', name: { en: 'Scholarship', th: 'ทุนการศึกษา' } }] }, w.settings);
      assert.equal(value.items[0].hidden, true);
      lists.saveList(w.settings, value);
      const seen = records.listsView();
      assert.ok(!seen.lists.admissionMethod.some((x) => x.key === 'quota'), 'hidden items are not offered');
      assert.ok(seen.lists.admissionMethod.some((x) => x.key === 'portfolio'));
      assert.equal(seen.retired.admissionMethod[0].key, 'quota', 'their names stay for the records that hold them');
      const s = await pupil('List Pupil');
      await refused(records.registry(maker, s, { 'admission.method': 'quota' }), 400, 'invalid_fields');
      const used = (await records.registry(maker, s, { 'admission.method': 'scholarship' })).change;
      await decide(judge, used.caseId, 'approve');
      const admin = await lists.adminView({ db, settings: w.settings });
      const method = admin.find((l) => l.list === 'admissionMethod');
      const row = (key) => method.items.find((x) => x.key === key);
      assert.deepEqual([row('quota').builtIn, row('quota').hidden, row('portfolio').builtIn, row('portfolio').hidden], [true, true, true, false]);
      assert.equal(row('scholarship').builtIn, false);
      assert.equal(row('scholarship').used, 1);
      assert.equal(row('portfolio').used, 0);
      const dropped = await lists.prepareSave({ db, settings: w.settings }, lists.readList({ list: 'admissionMethod', items: [{ key: 'quota', hidden: true, name: { en: 'Quota', th: 'โควตา' } }] }, w.settings));
      assert.equal(dropped.items.find((x) => x.key === 'scholarship').hidden, true, 'used by a record: hidden, not deleted');
      lists.saveList(w.settings, lists.readList({ list: 'admissionMethod', items: [{ key: 'extra', name: { en: 'Extra', th: 'เพิ่ม' } }] }, w.settings));
      const gone = await lists.prepareSave({ db, settings: w.settings }, lists.readList({ list: 'admissionMethod', items: [{ key: 'quota', name: { en: 'Quota', th: 'โควตา' } }] }, w.settings));
      assert.ok(!gone.items.some((x) => x.key === 'extra'), 'an unused custom item is deleted');
    }));

    await check('records fixes: a teacher with advisees gets the records entry in the menu and the profile; one without gets nothing', async () => {
      const source = read(root, 'public', 'js', 'core', 'menus.js');
      const { menuFor } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${Math.random()}`);
      const hrefs = (me) => menuFor({ user: {}, canChangePassword: true, ...me }).items.filter((i) => i.href === '/record').map((i) => i.id);
      assert.deepEqual(hrefs({ permissions: ['sign.requests'], records: { own: false, advisor: true } }), ['record-find']);
      assert.deepEqual(hrefs({ permissions: ['sign.requests'], records: { own: false } }), []);
      assert.deepEqual(hrefs({ permissions: ['sign.requests'] }), []);
      assert.match(read(root, 'public', 'js', 'pages', 'profile.js'), /records\.advisor/);
      const { createAdviseeCheck } = require('../../server/lib/records/advisees');
      let clock = 0;
      let scans = 0;
      const people = [{ id: 'a', advisorId: 't1', advisorRecords: 't1' }, { id: 't1', advisorId: 't1', advisorRecords: 't1' }, { id: 'b', advisorId: 't3' }];
      const db = { listUsers: async () => { scans += 1; return people; } };
      const has = createAdviseeCheck({ now: () => clock });
      assert.equal(await has(db, { id: 't1' }), true);
      assert.equal(await has(db, { id: 't2' }), false);
      assert.equal(await has(db, { id: 't3' }), false, 'an advisor link that is not confirmed gives no records entry');
      await has(db, { id: 't1' });
      assert.equal(scans, 3, 'the answer is kept for a few minutes');
      clock = 10 * 60e3;
      await has(db, { id: 't1' });
      assert.equal(scans, 4);
    });

    await check('records fixes: the admin page for the lists, the advisor entry and the family notice are wired', () => {
      assert.match(read(root, 'views', 'admin.html'), /data-view="reclists"/);
      assert.match(read(root, 'public', 'js', 'core', 'features.js'), /reclists/);
      assert.match(read(root, 'public', 'js', 'pages', 'admin.js'), /setUpRecordLists/);
      assert.ok(fs.existsSync(path.join(root, 'public', 'js', 'pages', 'admin-reclists.js')));
      assert.ok(fs.existsSync(path.join(root, 'public', 'css', 'pages', 'admin-reclists.css')));
      const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
      const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));
      for (const k of ['recpage.familyNotice', 'recpage.familyNoticeReview']) assert.ok(en[k] && th[k], k);
      const mine = Object.keys(en).filter((k) => k.startsWith('reclists.'));
      assert.ok(mine.length >= 10);
      assert.deepEqual(mine.filter((k) => !th[k]), []);
    });
  } finally {
    Object.assign(console, consoleWas);
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }
}

module.exports = { recordFixChecks };

if (require.main === module) {
  const results = [];
  const check = async (name, fn) => {
    try {
      await fn();
      results.push(['ok', name]);
    } catch (err) {
      results.push(['FAIL', `${name} — ${err.message}`]);
    }
  };
  recordFixChecks({ check, root: path.resolve(__dirname, '..', '..') }).then(() => {
    for (const [mark, name] of results) if (mark !== 'ok') console.log(`FAIL ${name}`);
    console.log(`${results.filter(([m]) => m === 'ok').length}/${results.length} passed`);
    process.exit(results.some(([m]) => m !== 'ok') ? 1 : 0);
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
