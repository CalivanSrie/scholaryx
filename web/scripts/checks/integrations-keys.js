'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { integrationsWorld, PASSWORD } = require('./integrations');

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

async function integrationsKeyChecks({ check, root }) {
  const w = await integrationsWorld(root);
  const { x, db, user, call, api, audits, keyFor, clock, refused, eligible, decide, ids } = w;
  try {
    await check('integrations keys: a key is random, shown once, stored only as its sha256, never audited or listed; bad, unknown, revoked, pending and expired keys all get the same 401', async () => {
      const a = await user('igA');
      const made = await keyFor('igA', { scopes: ['org.read'] });
      const text = made.secret;
      const parsed = x.parseKey(text);
      const stored = await db.getApiKey(made.key.id);
      assert.equal(stored.secretHash, sha(text));
      assert.equal(stored.prefix, parsed.prefix);
      const dump = JSON.stringify(await db.listApiKeys({ limit: 200 }));
      assert.ok(!dump.includes(parsed.secret), 'the secret part is not stored');
      const listed = (await call('GET', '/api/admin/integrations/keys', { user: a })).out;
      assert.ok(!JSON.stringify(listed).includes(parsed.secret) && !JSON.stringify(listed).includes(stored.secretHash), 'the list holds neither the key nor its hash');
      assert.ok(!JSON.stringify((await call('GET', `/api/admin/integrations/keys/${made.key.id}`, { user: a })).out).includes(stored.secretHash));
      assert.ok(!audits.some((e) => JSON.stringify(e).includes(parsed.secret) || JSON.stringify(e).includes(stored.secretHash)), 'never audited');
      assert.ok(audits.some((e) => e.action === 'api_key_created' && e.name.includes(made.key.id) && e.name.includes('org.read')));
      const other = await keyFor('igA', { scopes: ['org.read'] });
      assert.notEqual(x.parseKey(other.secret).secret, parsed.secret);
      assert.equal((await api('/api/v1/org/units', { key: text })).status, 200);
      const wrongSecret = `scx_${parsed.prefix}_${'A'.repeat(43)}`;
      const unknownPrefix = `scx_ZZZZZZZZ_${parsed.secret}`;
      const answers = [];
      for (const k of [wrongSecret, unknownPrefix, 'scx_short', `${text}x`]) answers.push(await api('/api/v1/org/units', { key: k }));
      answers.push(await api('/api/v1/org/units', { headers: { authorization: `Basic ${Buffer.from(`a:${text}`).toString('base64')}` } }));
      answers.push(await api(`/api/v1/org/units?key=${encodeURIComponent(text)}`));
      answers.push(await api(`/api/v1/org/units?access_token=${encodeURIComponent(text)}`));
      for (const r of answers) assert.deepEqual([r.status, r.code], [401, 'invalid_key']);
      const pending = await x.createKey(a, { name: 'Waiting', scopes: ['people.read'] }, { prove: w.prove });
      assert.equal(pending.key.status, 'pending');
      assert.equal(pending.secret, undefined, 'a pending key shows nothing');
      await x.revokeKey(a, made.key.id, { version: made.key.version }, { prove: w.prove });
      assert.deepEqual([(await api('/api/v1/org/units', { key: text })).status, (await api('/api/v1/org/units', { key: text })).code], [401, 'invalid_key'], 'revoked');
      const soon = await keyFor('igA', { scopes: ['org.read'], expiresOn: x.addDays(x.today(), 1) });
      assert.equal((await api('/api/v1/org/units', { key: soon.secret })).status, 200);
      clock.add(3 * 864e5);
      try {
        const r = await api('/api/v1/org/units', { key: soon.secret });
        assert.deepEqual([r.status, r.code], [401, 'invalid_key'], 'expired');
        const run = await x.runExpire();
        assert.ok(run.expired >= 1);
        assert.equal((await db.getApiKey(soon.key.id)).status, 'expired');
        assert.ok(audits.some((e) => e.action === 'api_key_expired' && e.name.includes(soon.key.id)));
      } finally {
        clock.reset();
      }
    });

    await check('integrations keys asvs3 4.1.5: every answer is signed for the key that asked, together with the address that was asked, so the other system sees when it was changed or belongs to another question', async () => {
      const { verify } = require('../../server/lib/integrations/egress');
      const k = await keyFor('igA', { scopes: ['org.read'] });
      const other = await keyFor('igA', { scopes: ['org.read'] });
      const asked = '/api/v1/org/units?limit=1';
      const r = await api(asked, { key: k.secret });
      const header = r.res.headers['x-scholaryx-signature'];
      const now = x.clock();
      assert.equal(verify(sha(k.secret), `GET ${asked}\n${r.res.sent}`, header, { now }), true);
      for (const [what, key, text] of [
        ['a changed answer', k, `GET ${asked}\n${r.res.sent.replace('"id"', '"Id"')}`], ['another question', k, `GET /api/v1/org/units\n${r.res.sent}`], ['another key', other, `GET ${asked}\n${r.res.sent}`],
      ]) assert.equal(verify(sha(key.secret), text, header, { now }), false, what);
      assert.equal(verify(sha(k.secret), `GET ${asked}\n${r.res.sent}`, header, { now: now + 301000 }), false, 'an old answer');
    });

    await check('integrations keys: allowFrom limits the caller address (403 address_not_allowed, logged), a missing scope is 403 scope_missing, the per-key limit answers 429 with Retry-After', async () => {
      const k = await keyFor('igA', { scopes: ['org.read'], allowFrom: ['203.0.113.0/24', '2001:db8::1'], ratePerMinute: 3 });
      assert.deepEqual((await db.getApiKey(k.key.id)).allowFrom, ['203.0.113.0/24', '2001:db8::1']);
      const inside = await api('/api/v1/org/units', { key: k.secret, ip: '203.0.113.50' });
      assert.equal(inside.status, 200);
      const outside = await api('/api/v1/org/units', { key: k.secret, ip: '198.51.100.9' });
      assert.deepEqual([outside.status, outside.code], [403, 'address_not_allowed']);
      const v6 = await api('/api/v1/org/units', { key: k.secret, ip: '2001:db8::1' });
      assert.equal(v6.status, 200);
      const calls = await db.listApiCalls({ keyId: k.key.id, limit: 10 });
      assert.ok(calls.some((c) => c.status === 403 && c.ip === '198.51.100.9'));
      assert.equal((await api('/api/v1/org/units', { key: k.secret, ip: '203.0.113.50' })).status, 200, 'the third call of three');
      const limited = await api('/api/v1/org/units', { key: k.secret, ip: '203.0.113.50' });
      assert.deepEqual([limited.status, limited.code], [429, 'too_many_requests']);
      assert.ok(limited.retryAfter > 0 && limited.retryAfter <= 60);
      assert.ok((await db.listApiCalls({ keyId: k.key.id, limit: 10 })).some((c) => c.status === 429));
      const scoped = await keyFor('igA', { scopes: ['org.read'] });
      const miss = await api('/api/v1/courses', { key: scoped.secret });
      assert.deepEqual([miss.status, miss.code], [403, 'scope_missing']);
      for (const [body, field] of [[{ allowFrom: ['0.0.0.0/0'] }, 'allowFrom'], [{ allowFrom: ['nonsense'] }, 'allowFrom'], [{ allowFrom: Array.from({ length: 21 }, (_, i) => `203.0.113.${i}`) }, 'allowFrom'],
        [{ scopes: ['grades.read'] }, 'scopes'], [{ scopes: [] }, 'scopes'], [{ ratePerMinute: 601 }, 'ratePerMinute'], [{ expiresOn: x.addDays(x.today(), 400) }, 'expiresOn'], [{ expiresOn: x.today() }, 'expiresOn'], [{ name: '' }, 'name']]) {
        const err = await refused(x.createKey(await user('igA'), { name: 'Bad', scopes: ['org.read'], ...body }, { prove: w.prove }), 'invalid_fields', 400);
        assert.ok(field in (err.data ? err.data.fields : err.fields), field);
      }
      const academics = w.off;
      academics.add('academics');
      try {
        assert.ok(!x.liveScopes().includes('academics.read') && !x.liveScopes().includes('enrolments.read'), 'a scope of a system that is off is not offered');
        await refused(x.createKey(await user('igA'), { name: 'Off', scopes: ['academics.read'] }, { prove: w.prove }), 'invalid_fields', 400);
      } finally {
        academics.delete('academics');
      }
    });

    await check('integrations keys: a personal scope waits for a second holder (never the creator, never the admin), approval lets the creator show it once within 24 hours, rejection revokes', async () => {
      const a = await user('igA');
      const p = await x.createKey(a, { name: 'HR feed', scopes: ['people.read', 'org.read'] }, { prove: w.prove });
      assert.equal(p.key.status, 'pending');
      const c = await db.getCase(p.caseId);
      assert.equal(c.type, 'integrations.key');
      assert.deepEqual(c.payload, { keyId: p.key.id, scopes: ['org.read', 'people.read'], version: 1 });
      assert.equal(await eligible('igA', p.caseId), false, 'never the creator');
      assert.equal(await eligible('admin', p.caseId), false, 'not the admin');
      assert.equal(await eligible('igFac', p.caseId), false, 'not a faculty holder');
      assert.equal(await eligible('igB', p.caseId), true);
      assert.equal((await api('/api/v1/people', { key: `scx_${p.key.prefix}_${'A'.repeat(43)}` })).status, 401);
      await refused(x.revealKey(a, p.key.id, {}, { prove: w.prove }), 'reveal_unavailable', 409);
      await decide('igB', p.caseId, 'approve');
      const approved = await db.getApiKey(p.key.id);
      assert.deepEqual([approved.status, approved.approvedBy, approved.caseId], ['active', ids.igB, null]);
      assert.ok(audits.some((e) => e.action === 'api_key_approved' && e.name.includes(p.key.id)));
      const view = (await call('GET', `/api/admin/integrations/keys/${p.key.id}`, { user: a })).out.key;
      assert.equal(view.canReveal, true);
      assert.equal((await call('GET', `/api/admin/integrations/keys/${p.key.id}`, { user: await user('igB') })).out.key.canReveal, false, 'only the creator');
      await refused(x.revealKey(await user('igB'), p.key.id, {}, { prove: w.prove }), 'reveal_unavailable', 409);
      const shown = await call('POST', `/api/admin/integrations/keys/${p.key.id}/reveal`, { user: a, body: { password: PASSWORD } });
      assert.equal(shown.status, 200);
      assert.equal((await db.getApiKey(p.key.id)).secretHash, sha(shown.out.secret));
      assert.equal((await api('/api/v1/people', { key: shown.out.secret })).status, 200);
      await refused(x.revealKey(a, p.key.id, {}, { prove: w.prove }), 'reveal_unavailable', 409);
      const late = await x.createKey(a, { name: 'Late', scopes: ['enrolments.read'] }, { prove: w.prove });
      await decide('igB', late.caseId, 'approve');
      clock.add(25 * 3600 * 1000);
      try {
        await refused(x.revealKey(a, late.key.id, {}, { prove: w.prove }), 'reveal_unavailable', 409);
        const rotated = await x.rotateKey(a, late.key.id, { version: (await db.getApiKey(late.key.id)).version }, { prove: w.prove });
        assert.ok(rotated.secret, 'after 24 hours only a rotation gives a usable key');
      } finally {
        clock.reset();
      }
      const no = await x.createKey(a, { name: 'Refused', scopes: ['people.read'] }, { prove: w.prove });
      await decide('igB', no.caseId, 'reject', 'not needed');
      assert.equal((await db.getApiKey(no.key.id)).status, 'revoked');
      const gone = await x.createKey(a, { name: 'Withdrawn', scopes: ['people.read'] }, { prove: w.prove });
      await x.revokeKey(a, gone.key.id, { version: gone.key.version }, { prove: w.prove });
      assert.equal((await db.getCase(gone.caseId)).status, 'cancelled', 'revoking a pending key cancels its approval');
      const stale = await x.createKey(a, { name: 'Stale', scopes: ['people.read'] }, { prove: w.prove });
      const k = await db.getApiKey(stale.key.id);
      await db.saveApiKey({ ...k, status: 'revoked', caseId: null }, { expectedVersion: k.version });
      await assert.rejects(decide('igB', stale.caseId, 'approve'), 'a key that moved on cannot be approved');
      await refused(x.guard(await db.getCase(stale.caseId), { action: 'approve' }), 'key_changed', 409);
      assert.equal((await db.getApiKey(stale.key.id)).status, 'revoked');
    });

    await check('integrations keys: rotate makes the old key stop at once, revoke is one way, versions guard both, the cap counts active and pending keys', async () => {
      const a = await user('igA');
      const k = await keyFor('igA', { scopes: ['org.read'] });
      const r = await call('POST', `/api/admin/integrations/keys/${k.key.id}/rotate`, { user: a, body: { version: 99, password: PASSWORD } });
      assert.equal(r.code, 'key_changed');
      const rot = await call('POST', `/api/admin/integrations/keys/${k.key.id}/rotate`, { user: a, body: { version: k.key.version, password: PASSWORD } });
      assert.equal(rot.status, 200);
      assert.equal(x.parseKey(rot.out.secret).prefix, k.key.prefix, 'the prefix stays');
      assert.equal((await api('/api/v1/org/units', { key: k.secret })).status, 401, 'the old key stops at once');
      assert.equal((await api('/api/v1/org/units', { key: rot.out.secret })).status, 200);
      assert.ok(audits.some((e) => e.action === 'api_key_rotated' && e.name.includes(k.key.id)));
      const rev = await call('POST', `/api/admin/integrations/keys/${k.key.id}/revoke`, { user: a, body: { version: rot.out.key.version, password: PASSWORD } });
      assert.equal(rev.out.key.status, 'revoked');
      const again = await call('POST', `/api/admin/integrations/keys/${k.key.id}/rotate`, { user: a, body: { version: rev.out.key.version, password: PASSWORD } });
      assert.equal(again.code, 'key_not_active');
      assert.equal((await api('/api/v1/org/units', { key: rot.out.secret })).status, 401);
      const open = await db.countApiKeys({ statuses: ['active', 'pending'] });
      await x.saveSettings('integrations', { maxKeys: open + 1, maxWebhooks: 10, defaultRate: 60, maxDays: 365 });
      try {
        await keyFor('igA', { scopes: ['org.read'] });
        await refused(keyFor('igA', { scopes: ['org.read'] }), 'too_many_keys', 409);
        const many = await Promise.allSettled([keyFor('igA', { scopes: ['org.read'] }), keyFor('igB', { scopes: ['org.read'] })]);
        assert.ok(many.every((m) => m.status === 'rejected'), 'parallel creates keep to the cap');
      } finally {
        await x.saveSettings('integrations', { maxKeys: 20, maxWebhooks: 10, defaultRate: 60, maxDays: 365 });
      }
      const calls = await call('GET', `/api/admin/integrations/keys/${k.key.id}/calls`, { user: a, query: { from: '2031-03-01', to: '2031-03-31' } });
      assert.equal(calls.status, 200);
      assert.ok(Array.isArray(calls.out.byRoute) && calls.out.total >= 1);
      assert.deepEqual(calls.out.byRoute, [{ route: '/api/v1/org/units', status: 200, n: calls.out.total }]);
      const bad = await call('GET', `/api/admin/integrations/keys/${k.key.id}/calls`, { user: a, query: { from: 'yesterday' } });
      assert.equal(bad.code, 'invalid_fields');
    });

    await check('integrations keys: a unit-limited key whose unit is unknown (deleted, or the unit tree not loaded) reads nothing, and a unit with an active or pending key cannot be deleted', async () => {
      const { units, access } = w;
      const { newUnitId } = require('../../server/lib/org');
      const spare = await db.createOrgUnit({ id: newUnitId(), kind: 'department', parentId: units.fac2.id, code: 'ig-spare', name: { en: 'Spare', th: 'สำรอง' }, subtype: '', siteCode: '', active: true, sort: 9 });
      await access.reload(db);
      const sec = await w.section('EX104', { teachers: ['teacher'], students: ['student', 'student2'] });
      const p = await x.createKey(await user('igA'), { name: 'Spare feed', scopes: ['people.read', 'enrolments.read', 'org.read', 'academics.read'], unitId: spare.id }, { prove: w.prove });
      await decide('igB', p.caseId, 'approve');
      const shown = await x.revealKey(await user('igA'), p.key.id, {}, { prove: w.prove });
      const err = await refused(db.deleteOrgUnit(spare.id), 'SCX_CONFLICT');
      assert.equal(err.field, 'api_keys');
      assert.ok((await db.listOrgUnits()).some((u) => u.id === spare.id), 'the unit stays');
      const pend = await x.createKey(await user('igA'), { name: 'Spare pending', scopes: ['people.read'], unitId: spare.id }, { prove: w.prove });
      assert.equal(pend.key.status, 'pending');
      assert.match(require('node:fs').readFileSync(require('node:path').join(root, 'server', 'api', 'org.js'), 'utf8'), /api_keys: 'unit_has_api_keys'/);
      const readsNothing = async (label) => {
        const people = await api('/api/v1/people?limit=200', { key: shown.secret });
        assert.deepEqual([people.status, people.body.items.length], [200, 0], `${label}: no people`);
        assert.equal((await api(`/api/v1/people/${ids.student}`, { key: shown.secret })).status, 404, `${label}: no single person`);
        assert.equal((await api(`/api/v1/people/${ids.far}`, { key: shown.secret })).status, 404, `${label}: no far person`);
        assert.equal((await api(`/api/v1/sections/${encodeURIComponent(sec.id)}/enrolments`, { key: shown.secret })).status, 404, `${label}: no enrolments`);
        for (const route of ['/api/v1/org/units', '/api/v1/courses', '/api/v1/curricula', '/api/v1/sections']) {
          const r = await api(route, { key: shown.secret });
          assert.deepEqual([r.status, r.body.items.length], [200, 0], `${label}: ${route}`);
        }
      };
      try {
        access.useOrg({ units: (await db.listOrgUnits()).filter((u) => u.id !== spare.id) });
        await readsNothing('unit gone');
        access.useOrg({ units: [] });
        await readsNothing('tree not loaded');
      } finally {
        await access.reload(db);
      }
      const back = await api('/api/v1/org/units', { key: shown.secret });
      assert.deepEqual(back.body.items.map((u) => u.id), [spare.id], 'the unit known again');
      const whole = await keyFor('igA', { scopes: ['org.read'] });
      assert.ok((await api('/api/v1/org/units?limit=200', { key: whole.secret })).body.items.length >= 6, 'a root key still reads the whole tree');
      await x.revokeKey(await user('igA'), p.key.id, { version: (await db.getApiKey(p.key.id)).version }, { prove: w.prove });
      await refused(db.deleteOrgUnit(spare.id), 'SCX_CONFLICT');
      await x.revokeKey(await user('igA'), pend.key.id, { version: (await db.getApiKey(pend.key.id)).version }, { prove: w.prove });
      assert.equal(await db.deleteOrgUnit(spare.id), true, 'revoked keys no longer hold the unit');
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { integrationsKeyChecks };
