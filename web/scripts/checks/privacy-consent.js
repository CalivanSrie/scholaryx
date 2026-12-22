'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { privacyWorld, publishNotice } = require('./privacy');

async function privacyConsentChecks({ check, root }) {
  const w = await privacyWorld(root);
  const { db, x, ids, user, call, audits, attentionOf, noticesOf, PASSWORD } = w;
  const MARK = 'PLANTED-CONSENT-TEXT-5512';
  const logs = [];
  const real = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(real)) console[k] = (...a) => { logs.push(a.map(String).join(' ')); };
  const restore = () => Object.assign(console, real);
  const purpose = (over = {}) => ({
    key: 'research.survey', name: { en: 'Join research surveys', th: 'เข้าร่วมแบบสำรวจวิจัย' }, description: { en: `We may invite you to surveys. ${MARK}`, th: 'เราอาจเชิญท่านตอบแบบสำรวจ' }, audience: 'everyone', ...over,
  });
  try {
    await check('privacy consent: adapter — append only, the latest row per person and purpose is the current state, counts and holders follow the text version', async () => {
      assert.equal(typeof db.updateConsent, 'undefined');
      assert.equal(typeof db.deleteConsent, 'undefined');
      const now = Date.parse('2031-03-01T00:00:00Z');
      const at = (m) => new Date(now + m * 60000).toISOString();
      await db.saveConsentPurpose({ key: 'adapter.check', source: 'custom', feature: null, name: { en: 'A', th: '' }, description: { en: 'B', th: '' }, audience: 'everyone', textVersion: 1, status: 'active', createdBy: 'x', updatedAt: at(0) }, { expectedVersion: 0 });
      await assert.rejects(db.saveConsentPurpose({ key: 'adapter.check', name: {}, description: {}, audience: 'everyone' }, { expectedVersion: 0 }), (e) => e.code === 'SCX_CONFLICT');
      const add = (userId, given, m, textVersion = 1) => db.addConsent({ id: `cn_${crypto.randomUUID()}`, userId, purposeKey: 'adapter.check', textVersion, given, at: at(m) });
      await add('a1', true, 1);
      await add('a1', false, 2);
      await add('a2', true, 3);
      await add('a3', true, 4);
      await add('a3', true, 5, 1);
      assert.deepEqual((await db.currentConsents({ userId: 'a1' })).map((c) => [c.purposeKey, c.given]), [['adapter.check', false]]);
      assert.equal(await db.countConsents({ userId: 'a1' }), 2, 'history kept');
      assert.deepEqual(await db.consentCounts({ purposeKeys: ['adapter.check'] }), [{ purposeKey: 'adapter.check', given: 2, notGiven: 1 }]);
      assert.equal(await db.countConsentHolders({ purposeKey: 'adapter.check' }), 2);
      const p = await db.getConsentPurpose('adapter.check');
      await db.saveConsentPurpose({ ...p, textVersion: 2 }, { expectedVersion: p.version });
      assert.deepEqual(await db.consentCounts({ purposeKeys: ['adapter.check'] }), [{ purposeKey: 'adapter.check', given: 0, notGiven: 3 }], 'a new text needs a new consent');
      await add('a2', true, 6, 2);
      assert.deepEqual((await db.listConsentHolders({ purposeKey: 'adapter.check' })).map((h) => h.userId), ['a2']);
    });

    await check('privacy consent: custom purposes need the right and proof, nothing is given by default, give and withdraw write one row each, a retired purpose takes no new consent', async () => {
      const dpo = await user('dpo');
      assert.equal((await call('POST', '/api/privacy/office/purposes', { user: await user('admin'), body: { ...purpose(), password: PASSWORD } })).status, 403);
      const noProof = await call('POST', '/api/privacy/office/purposes', { user: dpo, body: purpose() });
      assert.ok(noProof.status >= 400 && noProof.status < 500);
      assert.deepEqual([(await call('POST', '/api/privacy/office/purposes', { user: dpo, body: { ...purpose({ key: 'Bad Key' }), password: PASSWORD } })).code], ['invalid_fields']);
      assert.equal((await call('POST', '/api/privacy/office/purposes', { user: dpo, body: { ...purpose({ key: 'records.sensitive' }), password: PASSWORD } })).code, 'purpose_exists');
      const made = await call('POST', '/api/privacy/office/purposes', { user: dpo, body: { ...purpose(), password: PASSWORD } });
      assert.equal(made.status, 201);
      assert.ok(audits.some((a) => a.action === 'consent_purpose_saved' && a.name.startsWith('research.survey')));
      const student = await user('student');
      const me = await call('GET', '/api/privacy/me', { user: student });
      const p = me.out.purposes.find((y) => y.key === 'research.survey');
      assert.deepEqual([p.source, p.given, p.at], ['custom', false, null], 'not given by default');
      const give = await call('POST', '/api/privacy/consents', { user: student, body: { purposeKey: 'research.survey', given: true } });
      assert.equal(give.out.purpose.given, true);
      const back = await call('POST', '/api/privacy/consents', { user: student, body: { purposeKey: 'research.survey', given: false } });
      assert.equal(back.out.purpose.given, false);
      await call('POST', '/api/privacy/consents', { user: student, body: { purposeKey: 'research.survey', given: true } });
      assert.equal(await db.countConsents({ userId: ids.student, purposeKey: 'research.survey' }), 3);
      const hist = (await call('GET', '/api/privacy/me', { user: student })).out.history;
      assert.deepEqual(hist.filter((r) => r.purposeKey === 'research.survey').map((r) => r.given), [true, false, true]);
      assert.equal((await call('POST', '/api/privacy/consents', { user: student, body: { purposeKey: 'records.sensitive', given: true } })).status, 404, 'a system purpose is a link only');
      assert.equal((await call('POST', '/api/privacy/consents', { user: student, body: { purposeKey: 'research.survey', given: 'yes' } })).code, 'invalid_fields');
      const cur = made.out.purpose;
      const retire = await call('PUT', '/api/privacy/office/purposes/research.survey', { user: dpo, body: { version: cur.version, name: cur.name, description: cur.description, audience: cur.audience, status: 'retired', password: PASSWORD } });
      assert.deepEqual([retire.out.purpose.status, retire.out.purpose.textVersion], ['retired', 1], 'a status change keeps the text version');
      assert.deepEqual([(await call('POST', '/api/privacy/consents', { user: await user('student2'), body: { purposeKey: 'research.survey', given: true } })).code], ['purpose_retired']);
      assert.equal(await db.countConsents({ userId: ids.student, purposeKey: 'research.survey' }), 3, 'history kept after retiring');
      const again = await call('PUT', '/api/privacy/office/purposes/research.survey', { user: dpo, body: { version: retire.out.purpose.version, name: cur.name, description: { en: 'New wording', th: '' }, audience: 'everyone', status: 'active', password: PASSWORD } });
      assert.equal(again.out.purpose.textVersion, 2);
      const after = (await call('GET', '/api/privacy/me', { user: student })).out.purposes.find((y) => y.key === 'research.survey');
      assert.deepEqual([after.given, after.outdated], [false, true], 'a new wording needs a new consent');
      const stale = await call('PUT', '/api/privacy/office/purposes/research.survey', { user: dpo, body: { version: 1, name: cur.name, description: cur.description, audience: 'everyone', status: 'active', password: PASSWORD } });
      assert.equal(stale.code, 'purpose_changed');
      const staffOnly = await call('POST', '/api/privacy/office/purposes', { user: dpo, body: { ...purpose({ key: 'staff.photos', audience: 'staff' }), password: PASSWORD } });
      assert.equal(staffOnly.status, 201);
      assert.equal((await call('POST', '/api/privacy/consents', { user: student, body: { purposeKey: 'staff.photos', given: true } })).status, 404, 'outside the purpose audience');
      const limited = [];
      const s3 = await user('student3');
      for (let i = 0; i < 21; i += 1) limited.push((await call('POST', '/api/privacy/consents', { user: s3, body: { purposeKey: 'research.survey', given: i % 2 === 0 } })).status);
      assert.equal(limited[20], 429, 'twenty an hour');
    });

    await check('privacy consent: the records purpose is a link that shows the record consent and never changes it', async () => {
      const student = await user('student');
      const before = JSON.stringify(await db.getStudentRecord(ids.student));
      const sys = (await call('GET', '/api/privacy/me', { user: student })).out.purposes.find((p) => p.key === 'records.sensitive');
      assert.ok(sys, 'shown to a student');
      assert.deepEqual([sys.source, sys.href, sys.given], ['system', '/record', false]);
      assert.equal(JSON.stringify(await db.getStudentRecord(ids.student)), before, 'the record is unchanged');
      assert.ok(!(await call('GET', '/api/privacy/me', { user: await user('teacher') })).out.purposes.some((p) => p.key === 'records.sensitive'), 'not for staff');
      w.off.add('studentRecords');
      try {
        assert.ok(!(await call('GET', '/api/privacy/me', { user: student })).out.purposes.some((p) => p.key === 'records.sensitive'), 'absent while its system is off');
      } finally {
        w.off.delete('studentRecords');
      }
      const office = await call('GET', '/api/privacy/office/purposes', { user: await user('dpo') });
      assert.deepEqual(office.out.system.map((p) => p.key), ['records.sensitive']);
      assert.ok(!office.out.items.some((p) => p.key === 'records.sensitive'));
    });

    await check('privacy consent: the people who agree are listed for the root holder only, each list writes access rows, the CSV is audited', async () => {
      const dpo = await user('dpo');
      await call('POST', '/api/privacy/consents', { user: await user('student2'), body: { purposeKey: 'staff.photos', given: true } });
      const t1 = await user('teacher');
      await call('POST', '/api/privacy/consents', { user: t1, body: { purposeKey: 'staff.photos', given: true } });
      assert.equal((await call('GET', '/api/privacy/office/purposes/staff.photos/holders', { user: await user('dpoFac') })).status, 403);
      assert.equal((await call('GET', '/api/privacy/office/purposes/records.sensitive/holders', { user: dpo })).status, 404, 'system purposes have no list');
      const before = await db.countDataAccess({ subjectId: ids.teacher, what: 'privacy.consents' });
      const list = await call('GET', '/api/privacy/office/purposes/staff.photos/holders', { user: dpo, query: { limit: 500 } });
      assert.deepEqual(list.out.items.map((i) => i.userId), [ids.teacher]);
      assert.equal(list.out.total, 1);
      assert.deepEqual(Object.keys(list.out.items[0]).sort(), ['at', 'name', 'studentId', 'unitId', 'unitName', 'userId']);
      assert.equal(await db.countDataAccess({ subjectId: ids.teacher, what: 'privacy.consents' }), before + 1, 'a list page is logged');
      const counts = (await call('GET', '/api/privacy/office/purposes', { user: dpo })).out.items.find((p) => p.key === 'staff.photos');
      assert.deepEqual([counts.given, counts.notGiven], [1, 0]);
      const csv = await call('GET', '/api/privacy/office/purposes/staff.photos/holders.csv', { user: dpo });
      assert.equal(csv.status, 200);
      assert.ok(csv.sent.body.includes(t1.studentId));
      assert.ok(audits.some((a) => a.action === 'consent_holders_exported' && a.name === 'staff.photos rows=1'));
    });

    await check('privacy consent: planted consent and request texts never reach audit, notices, attention items or log lines', async () => {
      const student = await user('student2');
      await publishNotice(w);
      await call('POST', '/api/privacy/requests', { user: student, body: { kind: 'other', text: `Planted ${MARK}` } });
      const dump = JSON.stringify([audits, await noticesOf(await user('dpo')), await noticesOf(student), await attentionOf(student), logs]);
      assert.ok(!dump.includes(MARK));
      assert.ok(!dump.includes('Planted'));
    });
  } finally {
    restore();
    w.cleanup();
  }
}

module.exports = { privacyConsentChecks };
