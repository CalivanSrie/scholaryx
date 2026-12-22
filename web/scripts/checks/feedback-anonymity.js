'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { feedbackWorld } = require('./feedback');

const ISO_TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d/;

async function feedbackAnonymityChecks({ check, root }) {
  const w = await feedbackWorld(root);
  const { x, db, ids, user, refused, audits, mails, call, q, units } = w;
  const said = [];
  const quiet = {};
  for (const level of ['log', 'warn', 'error', 'info']) {
    quiet[level] = console[level];
    console[level] = (...a) => { said.push(a.map(String).join(' ')); };
  }
  const restore = () => { for (const [k, fn] of Object.entries(quiet)) console[k] = fn; };
  const fileOf = () => JSON.parse(fs.readFileSync(path.join(w.tmp, 'db.json'), 'utf8'));
  try {
    const mixed = ['student', 'student2', 'student3', 'student4'];
    const onlyAnon = 'student6';
    const onlyNamed = 'student5';
    const marker = (kind, k, i) => `zq${kind}${k}${i}marker`;
    const sentIds = [];
    const codes = [];
    const anonMarkers = [];
    const namedMarkers = [];
    const sendAs = async (k, anonymous, i) => {
      const m = marker(anonymous ? 'anon' : 'named', k, i);
      const out = await x.send(await user(k), { topic: ['teaching', 'it', 'other'][i % 3], unitId: [units.fac.id, units.dept.id, units.top.id][i % 3], subject: `${m} subject`, text: `${m} body`, anonymous });
      (anonymous ? anonMarkers : namedMarkers).push(m);
      if (anonymous) codes.push({ code: out.followCode, marker: m });
      sentIds.push(out.id);
      return out;
    };
    for (let i = 0; i < 6; i += 1) for (const k of mixed) { await sendAs(k, false, i); await sendAs(k, true, i); }
    for (let i = 0; i < 6; i += 1) { await sendAs(onlyAnon, true, i); await sendAs(onlyNamed, false, i); }
    const viaRoute = await call('POST', '/api/feedback', { user: await user('student'), body: { topic: 'it', subject: 'zqroutesubject', text: 'zqroutebody', anonymous: true } });
    restore();

    const people = {};
    for (const k of [...mixed, onlyAnon, onlyNamed]) {
      const u = await user(k);
      people[k] = { id: u.id, name: u.name, email: u.email, studentId: u.studentId };
    }
    const idsOfAnon = (k) => Object.values(people[k]);

    await check('feedback anonymity: the stored anonymous items hold no sender id, name, email, student number or instant; named and anonymous items have the same keys; the store is in random order', async () => {
      assert.equal(viaRoute.status, 201);
      assert.deepEqual(Object.keys(viaRoute.out), ['followCode']);
      const file = fileOf();
      const rows = file.feedback;
      assert.equal(rows.length, 6 * 2 * mixed.length + 12 + 1);
      const keys = JSON.stringify(Object.keys(rows[0]).sort());
      for (const r of rows) assert.equal(JSON.stringify(Object.keys(r).sort()), keys, 'the same shape for named and anonymous items');
      const anon = rows.filter((r) => r.anonymous);
      assert.equal(anon.length, 6 * mixed.length + 6 + 1);
      const everyone = Object.values(people).flatMap((p) => Object.values(p));
      for (const r of anon) {
        const text = JSON.stringify(r);
        assert.equal(r.senderId, null);
        assert.match(r.followHash, /^[0-9a-f]{64}$/);
        assert.equal(r.updatedAt, null);
        assert.doesNotMatch(text, ISO_TIME, 'no instant on an anonymous item');
        assert.match(r.createdOn, /^\d{4}-\d{2}-\d{2}$/);
        for (const v of everyone) assert.ok(!text.includes(v), `no ${v} on an anonymous item`);
      }
      for (const r of rows.filter((x2) => !x2.anonymous)) {
        assert.equal(r.followHash, null);
        assert.ok(Object.values(people).some((p) => p.id === r.senderId));
        assert.doesNotMatch(JSON.stringify(r), ISO_TIME, 'named items carry a date too');
      }
      const order = rows.map((r) => r.id);
      assert.deepEqual(order, [...order].sort(), 'the file keeps items sorted by their random id');
      assert.notDeepEqual(order, sentIds, 'not in send order');
      const text = JSON.stringify(file);
      for (const m of anonMarkers) assert.equal(text.split(m).length - 1, 2, `${m} only in its own item (subject and body)`);
      for (const { code } of codes) assert.ok(!text.includes(code) && !text.includes(code.replace(/-/g, '')), 'a follow code is never stored');
      const anonRows = rows.filter((r) => r.anonymous);
      assert.equal(new Set(anonRows.map((r) => r.followHash)).size, anonRows.length, 'hashes are unique');
      if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
        const pg = require('pg');
        const client = new pg.Client({ connectionString: process.env.SCX_DB_URL });
        await client.connect();
        try {
          const cols = (await client.query('SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY column_name', ['scx_feedback'])).rows.map((r) => r.column_name);
          assert.deepEqual(cols, ['anonymous', 'body', 'closed_on', 'closed_reason', 'created_on', 'follow_hash', 'id', 'replies', 'sender_id', 'status', 'subject', 'topic', 'unit_id', 'updated_at', 'version']);
          await assert.rejects(client.query(`INSERT INTO scx_feedback (id, unit_id, topic, subject, body, anonymous, sender_id, created_on) VALUES ('fb_x', 'u', 't', 's', 'b', TRUE, 'someone', '2026-01-01')`));
        } finally {
          await client.end();
        }
      }
    });

    await check('feedback anonymity: an anonymous send writes nothing else — no audit row, mail, log line, notice or change to any other stored data; refused sends write nothing', async () => {
      assert.deepEqual(audits.filter((a) => /feedback/.test(a.action)), [], 'no audit row for any send');
      assert.deepEqual(mails, [], 'no mail');
      const everything = JSON.stringify({ said, audits, mails });
      for (const m of [...anonMarkers, ...namedMarkers, 'zqroutesubject']) assert.ok(!everything.includes(m), m);
      for (const k of Object.keys(people)) for (const v of idsOfAnon(k)) assert.ok(!said.join('\n').includes(v), `no log line names ${v}`);
      const before = fileOf();
      const { feedback: kept, ...rest } = before;
      const a = await x.send(await user(onlyAnon), { topic: 'it', unitId: units.fac.id, subject: 'one more', text: 'body', anonymous: true });
      assert.ok(a.followCode);
      const after = fileOf();
      assert.equal(after.feedback.length, kept.length + 1);
      const { feedback: ignored, ...restAfter } = after;
      assert.deepEqual(restAfter, rest, 'nothing but the item changed');
      const count = after.feedback.length;
      await refused(x.send(await user(onlyAnon), { topic: 'nope', unitId: units.fac.id, subject: 's', text: 't', anonymous: true }), 'invalid_fields', 400);
      await refused(x.send(await user(onlyAnon), { topic: 'it', subject: 's', text: 't', anonymous: 'yes' }), 'invalid_fields', 400);
      assert.equal(fileOf().feedback.length, count);
      assert.deepEqual(audits.filter((x2) => /feedback/.test(x2.action)), []);
      const notices = [];
      for (const k of [...Object.keys(people), 'fbRoot', 'fbFac', 'fbDept', 'teacher']) notices.push(...await x.noticesFor(await user(k), Date.now() - 30 * 864e5));
      assert.ok(notices.length > 0);
      assert.ok(!JSON.stringify(notices).match(/zq\w+marker/), 'no notice holds text');
      assert.deepEqual(await x.noticesFor(await user(onlyAnon), 0), [], 'nothing towards an anonymous sender');
    });

    await check('feedback anonymity: the follow code shows status and replies to whoever holds it; any wrong code is 404; the stored hash is sha256 of the normalized code', async () => {
      const [first, second] = codes;
      const stranger = await user('student5');
      const out = await x.follow(stranger, { code: first.code });
      assert.deepEqual(Object.keys(out).sort(), ['createdOn', 'replies', 'status', 'subject', 'topic']);
      assert.equal(out.subject, `${first.marker} subject`);
      assert.equal(out.status, 'new');
      const variants = [first.code.toLowerCase(), first.code.replace(/-/g, ''), ` ${first.code} `, first.code.replace(/0/g, 'O').replace(/1/g, 'l')];
      for (const v of variants) assert.equal((await x.follow(stranger, { code: v })).subject, out.subject, v);
      const expected = crypto.createHash('sha256').update(`scx-feedback|${first.code.replace(/-/g, '')}`).digest('hex');
      assert.equal((await db.findFeedbackByFollow(expected)).subject, out.subject);
      for (const bad of ['AAAA-AAAA-AAAA-AAAA', 'short', '', first.code.slice(0, -1), `${first.code}X`, 12345, null, undefined, {}, [first.code], 'U'.repeat(16)]) {
        await refused(x.follow(stranger, { code: bad }), 'not_found', 404);
      }
      await refused(x.follow(stranger, null), 'not_found', 404);
      await refused(x.follow({ ...stranger, active: false }, { code: first.code }), 'not_found', 404);
      const item = (await x.officeList(await user('fbRoot'), q({ anonymous: 'true', q: first.marker }))).items[0];
      const seen = (await x.officeItem(await user('fbRoot'), item.id)).item;
      const answered = await x.reply(await user('fbRoot'), item.id, { version: seen.version, text: 'Thank you, we are looking into it.' });
      assert.equal(answered.item.sender, null);
      const again = await x.follow(await user('student2'), { code: first.code });
      assert.deepEqual([again.status, again.replies.map((r) => r.text), Object.keys(again.replies[0]).sort()], ['answered', ['Thank you, we are looking into it.'], ['on', 'text']]);
      assert.equal((await x.follow(stranger, { code: second.code })).status, 'new');
      const named = (await x.officeList(await user('fbRoot'), q({ anonymous: 'false', limit: 1 }))).items[0];
      assert.equal(named.anonymous, false);
      for (const code of codes.slice(0, 3)) assert.ok((await db.findFeedbackByFollow(crypto.createHash('sha256').update(`scx-feedback|${code.code.replace(/-/g, '')}`).digest('hex'))).followHash);
      const staged = JSON.stringify(await db.getFeedback(item.id));
      assert.ok(!staged.includes(first.code));
    });

    await check('feedback anonymity: the office sees sender null on anonymous items; no list, item, report, count or notice names an anonymous sender; an account that only sent anonymously has no items of its own', async () => {
      const root2 = await user('fbRoot');
      const seen = [];
      const all = [];
      for (let offset = 0; ; offset += 200) {
        const part = await x.officeList(root2, q({ limit: 200, offset }));
        all.push(...part.items);
        seen.push(part);
        if (offset + 200 >= part.total) break;
      }
      assert.ok(all.length >= 50);
      assert.ok(all.filter((i) => i.anonymous).every((i) => i.sender === null));
      assert.ok(all.filter((i) => !i.anonymous).every((i) => i.sender && i.sender.name));
      for (const i of all.filter((i2) => i2.anonymous).slice(0, 10)) seen.push(await x.officeItem(root2, i.id));
      seen.push(await x.report(root2, q()));
      seen.push(await x.officeList(root2, q({ anonymous: 'true' })));
      seen.push(await x.options(await user(onlyAnon)));
      seen.push(await x.me(await user(onlyAnon), q()));
      const text = JSON.stringify(seen);
      for (const v of idsOfAnon(onlyAnon)) assert.ok(!text.includes(v), `${v} appears nowhere`);
      assert.ok(text.includes(people[onlyNamed].name), 'a named sender is shown');
      assert.equal((await x.me(await user(onlyAnon), q())).total, 0);
      assert.equal(await db.countFeedback({ senderId: people[onlyAnon].id }), 0);
      assert.equal((await db.listFeedback({ anonymous: true, limit: 200 })).filter((i) => i.senderId).length, 0);
      const mixedOwn = await x.me(await user('student'), q());
      assert.ok(mixedOwn.items.every((i) => !i.subject.includes('anon')), 'a sender never sees the anonymous items of the same account');
      assert.equal(mixedOwn.total, 6);
    });
  } finally {
    restore();
    w.cleanup();
  }
}

module.exports = { feedbackAnonymityChecks };
