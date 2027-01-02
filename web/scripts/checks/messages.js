'use strict';

/**
 * The contact pages (/contact, /qa, /feedback) and their inbox in /site, on a server of their own (its own
 * limits and a small fake mail server, so no real email leaves the computer):
 *   - the pages are made on the server; their forms work without JavaScript (plain post, then "thank you")
 *     and through the API; other websites cannot post them
 *   - every field is checked: required fields, lengths, e-mail and phone, no HTML, a signed time stamp
 *   - a robot that fills the hidden field is thanked and nothing is saved; one address may send only a few
 *   - staff read, answer (also by e-mail) and publish Q&A; /qa shows question and answer, never who asked
 *   - the map is only a Google Maps embed and only that page may show it; faculty contacts are checked
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { fakeSmtp } = require('./mail');
const { testPort, waitForServer } = require('../lib/ports');
const { useSampleConfig } = require('../lib/fixtures');
const { assertLinear } = require('../lib/growth');
const msg = require('../../server/lib/messages');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The database adapters, side by side: the same messages and the same calls must give the same answers.
 * Always the json adapter; the PostgreSQL one too when the checks run on PostgreSQL (npm run check:postgres).
 */
async function adapterChecks({ check, root }) {
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-msgdb-'));
  const adapters = [['json', await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root })]];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    adapters.push(['postgres', await createDb({ ...loadConfig().database, adapter: 'postgres' }, { root })]);
  }
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const sample = [
    { id: id(1), kind: 'contact', category: '', name: 'ก ข', email: 'a@example.org', phone: '', subject: 'เรื่อง 1', body: 'หนึ่ง', createdAt: '2026-11-01T01:00:00.000Z' },
    { id: id(2), kind: 'qa', category: 'ทุนการศึกษา', name: 'ค ง', email: 'b@example.org', phone: '081 234 5678', subject: '', body: 'สอง\nบรรทัดสอง', createdAt: '2026-11-02T01:00:00.000Z' },
    { id: id(3), kind: 'qa', category: 'การรับสมัคร', name: 'จ ฉ', email: 'c@example.org', phone: '081 234 5679', subject: '', body: '', createdAt: '2026-11-03T01:00:00.000Z' },
    { id: id(4), kind: 'feedback', category: 'praise', name: '', email: '', phone: '', subject: 'ชม', body: 'ดีมาก', createdAt: '2026-11-03T01:00:00.000Z' },
  ].map((m) => ({ ...m, status: 'new', answer: '', answeredBy: '', answeredAt: null, published: false, ipHash: 'h'.repeat(32) }));
  const run = async (db) => {
    const out = {};
    out.created = [];
    for (const m of sample) out.created.push(await db.createMessage(m));
    out.all = await db.listMessages({});
    out.qa = await db.listMessages({ kind: 'qa' });
    out.paged = await db.listMessages({ limit: 2, offset: 1 });
    out.answered = await db.updateMessage(id(2), { answer: 'มีครับ', answeredBy: 'วิชัย', answeredAt: '2026-11-04T01:00:00.000Z', status: 'answered', published: true });
    out.untouched = await db.updateMessage(id(1), {});
    out.published = await db.listMessages({ kind: 'qa', published: true });
    out.privateQa = await db.listMessages({ kind: 'qa', published: false });
    out.byStatus = await db.listMessages({ status: 'answered' });
    out.counts = await db.countMessages({});
    out.countsQa = await db.countMessages({ kind: 'qa' });
    out.countsPublic = await db.countMessages({ kind: 'qa', published: true });
    out.one = await db.getMessage(id(4));
    out.missing = await db.getMessage(id(99));
    out.updateMissing = await db.updateMessage(id(99), { status: 'read' });
    out.deleted = [await db.deleteMessage(id(3)), await db.deleteMessage(id(3))];
    out.after = await db.countMessages({});
    for (const m of sample) await db.deleteMessage(m.id); // leave the test database as it was
    return out;
  };
  try {
    const results = [];
    for (const [name, db] of adapters) {
      await check(`messages in the database (${name}): saved, filtered, counted, answered, deleted`, async () => {
        const r = await run(db);
        assert.deepEqual(r.created, sample, 'stored as given');
        assert.deepEqual(r.all.map((m) => m.id), [id(4), id(3), id(2), id(1)], 'newest first, then id');
        assert.deepEqual(r.paged.map((m) => m.id), [id(3), id(2)]);
        assert.deepEqual(r.qa.map((m) => m.id), [id(3), id(2)]);
        assert.equal(r.answered.answer, 'มีครับ');
        assert.equal(r.answered.published, true);
        assert.equal(r.untouched.status, 'new');
        assert.deepEqual(r.published.map((m) => m.id), [id(2)]);
        assert.deepEqual(r.privateQa.map((m) => m.id), [id(3)]);
        assert.deepEqual(r.byStatus.map((m) => m.id), [id(2)]);
        assert.deepEqual(r.counts, { new: 3, read: 0, answered: 1, closed: 0, total: 4 });
        assert.deepEqual(r.countsQa, { new: 1, read: 0, answered: 1, closed: 0, total: 2 });
        assert.deepEqual(r.countsPublic, { new: 0, read: 0, answered: 1, closed: 0, total: 1 });
        assert.equal(r.missing, null);
        assert.equal(r.updateMissing, null);
        assert.deepEqual(r.deleted, [true, false]);
        assert.equal(r.after.total, 3);
        results.push(r);
      });
    }
    if (adapters.length > 1) {
      await check('messages in the database: PostgreSQL answers exactly like json', async () => {
        assert.equal(results.length, 2, 'both adapters ran');
        assert.deepEqual(results[1], results[0]);
      });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function textChecks({ check }) {
  await check('messages: the time to read a message grows only with its length, also for long runs of spaces, and ordinary text stays as it was typed', async () => {
    const send = (body) => msg.validateSubmission('contact', { name: 'ก ข', email: 'a@example.org', subject: 'เรื่อง', body });
    await assertLinear('spaces', (n) => `${' '.repeat(n)}x`, send);
    await assertLinear('tabs and spaces', (n) => `a${'\t '.repeat(n / 2)}x`, send);
    await assertLinear('lines of spaces', (n) => `a${`${' '.repeat(99)}\n`.repeat(n / 100)}x`, send);
    await assertLinear('one line', (n) => `x${' '.repeat(n)}x`, (name) => msg.validateSubmission('contact', { name }));
    await assertLinear('answer', (n) => `x${' '.repeat(n)}x`, (intro) => msg.normalizeContactSettings({ intro: { en: intro } }));
    assert.equal(send(`${' '.repeat(60000)}x`).value.body, 'x');
    assert.equal(send(`x${' '.repeat(60000)}x`).errors.body, 'too_long');
    assert.equal(send('  หนึ่ง \t\nสอง  สาม\t\n \n\n\n  สี่\u00a0\nห้า  ').value.body, 'หนึ่ง\nสอง  สาม\n\n  สี่\u00a0\nห้า');
  });

  await check('messages: a long text that is not a map is refused at once, and a pasted map code still gives its link', async () => {
    await assertLinear('unfinished frames', (n) => '<iframe '.repeat(n / 8), (map) => msg.validateContactSettings({ map }));
    assert.equal(msg.validateContactSettings({ map: '<iframe '.repeat(8000) }).errors['contact.map'], 'bad_map');
    const link = `https://www.google.com/maps/embed?pb=${'!1m18'.repeat(790)}`;
    const code = `<iframe title="Map" src="${link}" width="600" height="450" style="border:0;" allowfullscreen="" loading="lazy"></iframe>`;
    for (const map of [link, code, code.replace(/"/g, "'"), ` ${code}\n`]) assert.deepEqual([msg.validateContactSettings({ map }).value.map, msg.validateContactSettings({ map }).errors], [link, {}]);
  });
}

async function messageChecks({ check, root }) {
  await textChecks({ check });
  await adapterChecks({ check, root });
  const smtp = await fakeSmtp();
  const port = await testPort();
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-messages-'));
  useSampleConfig(path.join(tmp, 'private'));
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      // Always json, like the mail checks: on PostgreSQL this server would share the test database (and its /edu
      // settings) with the main test server. The PostgreSQL adapter is compared with json in adapterChecks below.
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json',
      SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
      SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '', SCX_PUBLIC_URL: base,
      SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${smtp.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'Scholaryx <no-reply@example.ac.th>',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  let cookie = '';
  async function call(method, url, { body, form, headers = {} } = {}) {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(form !== undefined ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : form !== undefined ? new URLSearchParams(form).toString() : undefined,
    });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=')) cookie = line.split(';')[0].endsWith('=') ? '' : line.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  }
  const signIn = async (identifier, password) => {
    cookie = '';
    return call('POST', '/api/auth/login', { body: { identifier, password } });
  };
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const tokenOf = (html) => (html.match(/name="_t" value="([^"]+)"/) || [])[1];
  const waitForMail = async (n) => {
    for (let i = 0; i < 50 && smtp.mails.length < n; i++) await sleep(100);
    return smtp.mails[n - 1];
  };

  const tokens = {};
  const good = {
    contact: () => ({ _t: tokens.contact, name: 'สมชาย ใจดี', email: 'somchai@example.org', phone: '02 000 0000 ต่อ 100', subject: 'ขอข้อมูลหลักสูตร', body: 'สวัสดีครับ\nขอรายละเอียดหลักสูตรวิศวกรรม' }),
    qa: () => ({ _t: tokens.qa, firstName: 'สมหญิง', lastName: 'ถามเก่ง', email: 'somying@example.org', phone: '081 234 5678', category: 'ทุนการศึกษา', body: 'มีทุนการศึกษาสำหรับนักศึกษาปีหนึ่งไหมคะ' }),
    feedback: () => ({ _t: tokens.feedback, category: 'complaint', subject: 'ห้องน้ำอาคาร 2', body: 'ก๊อกน้ำเสียหลายจุด' }),
  };
  let qaId = '';

  try {
    await waitForServer(server, port, () => log);

    await check('contact pages: /contact, /qa and /feedback are made on the server, each with its own form', async () => {
      for (const kind of msg.KINDS) {
        const r = await call('GET', `/${kind}`);
        assert.equal(r.status, 200, `/${kind}`);
        assert.match(r.data, new RegExp(`<form class="ct-form" id="ct-${kind}-form" action="/${kind}" method="post"`));
        assert.match(r.data, /<input id="ct-\w+-website" name="website" type="text" tabindex="-1" autocomplete="off" value="">/, 'hidden field for robots');
        assert.match(r.data, /<p class="ct-privacy">/, 'privacy note');
        assert.match(r.data, /<header class="st-head">/, 'same frame as the university pages');
        assert.match(r.data, /<a href="\/qa"( aria-current="page")?>ถาม-ตอบ \(Q&amp;A\)<\/a>/, 'the Contact menu lists the three pages');
        tokens[kind] = tokenOf(r.data);
        assert.ok(tokens[kind], 'signed time stamp');
      }
      const contact = await call('GET', '/contact');
      assert.match(contact.data, /<li class="st-menu__item st-menu__item--sub"><a class="is-current" href="\/contact">ติดต่อเรา<\/a>/, 'Contact opens its first page');
      assert.doesNotMatch(contact.data, /<iframe/, 'no map until one is set');
      assert.doesNotMatch(contact.headers.get('content-security-policy'), /frame-src/);
      assert.match(contact.data, /href="mailto:edu@example\.edu"/, "the footer's contact details");
      const qa = await call('GET', '/qa');
      assert.match(qa.data, /<option value="การรับสมัคร">การรับสมัคร<\/option>/, 'default topics');
      assert.match((await call('GET', '/feedback?lang=en')).data, /<input type="radio" name="category" value="complaint" required><span>Complaint<\/span>/);
      assert.match((await call('GET', '/sitemap.xml')).data, /\/qa<\/loc>/);
    });

    await check('contact pages: a form sent at once (by a robot) or without its stamp is refused kindly', async () => {
      const fast = await call('POST', '/api/messages/contact', { body: good.contact() });
      assert.equal(fast.status, 400);
      assert.equal(fast.data.fields.form, 'too_fast');
      await sleep(3200); // people need longer than this to fill a form
      const none = await call('POST', '/api/messages/contact', { body: { ...good.contact(), _t: '' } });
      assert.equal(none.data.fields.form, 'form_expired');
      const moved = await call('POST', '/api/messages/qa', { body: { ...good.qa(), _t: tokens.contact } });
      assert.equal(moved.data.fields.form, 'form_expired', "one form's stamp does not fit another");
    });

    await check('contact pages: every field is checked (required, length, e-mail, phone, choices, no HTML)', async () => {
      const fields = async (kind, over) => (await call('POST', `/api/messages/${kind}`, { body: { ...good[kind](), ...over } })).data.fields || {};
      assert.deepEqual(await fields('contact', { name: '', subject: ' ', body: '' }), { name: 'required', subject: 'required', body: 'required' });
      assert.equal((await fields('contact', { email: 'not-an-email' })).email, 'bad_email');
      assert.equal((await fields('contact', { email: '' })).email, 'required');
      assert.equal((await fields('contact', { phone: 'call me' })).phone, 'bad_phone');
      assert.equal((await fields('contact', { body: 'x'.repeat(3001) })).body, 'too_long');
      assert.equal((await fields('contact', { body: 'hello <script>alert(1)</script>' })).body, 'no_html');
      assert.equal((await fields('contact', { subject: '<a href="x">win</a>' })).subject, 'no_html');
      assert.equal((await fields('qa', { category: 'ไม่มีหมวดนี้' })).category, 'bad_choice');
      assert.equal((await fields('qa', { phone: '' })).phone, 'required');
      assert.equal((await fields('feedback', { category: 'other' })).category, 'bad_choice');
      // Each probe below has one field wrong on purpose, so nothing is saved (the limit counts saved messages).
      assert.deepEqual(await fields('feedback', { subject: '' }), { subject: 'required' }, 'feedback needs no name, e-mail or phone');
      assert.deepEqual(await fields('contact', { name: '', body: 'a < b and c > d, <3' }), { name: 'required' }, 'a plain "<" is fine');
    });

    await check('contact pages: without JavaScript, a wrong form comes back with the typed values and what to fix', async () => {
      const r = await call('POST', '/contact', { form: { ...good.contact(), email: 'wrong', body: 'ข้อความ <b>ตัวหนา</b>' } });
      assert.equal(r.status, 400);
      assert.match(r.data, /<div class="ct-alert ct-alert--error" role="alert"/);
      assert.match(r.data, /id="ct-contact-email-error">อีเมลไม่ถูกต้อง</);
      assert.match(r.data, /value="สมชาย ใจดี"/, 'typed values are kept');
      assert.match(r.data, /ข้อความ &lt;b&gt;ตัวหนา&lt;\/b&gt;<\/textarea>/, 'and shown as text, never as HTML');
      assert.match(r.data, /<meta name="robots" content="noindex, follow">/);
    });

    await check('contact pages: other websites cannot post the forms', async () => {
      assert.equal((await call('POST', '/contact', { form: good.contact(), headers: { Origin: 'https://evil.example' } })).status, 403);
      assert.equal((await call('POST', '/contact', { form: good.contact(), headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
      assert.equal((await call('POST', '/contact', { body: good.contact() })).status, 415, 'the page takes a plain form only');
      assert.equal((await call('POST', '/api/messages/contact', { body: good.contact(), headers: { Origin: 'https://evil.example' } })).status, 403);
      assert.equal((await call('POST', '/api/messages/contact', { form: good.contact() })).status, 415, 'the API takes JSON only');
      assert.equal((await call('POST', '/api/messages/other', { body: good.contact() })).status, 404);
    });

    await check('contact form without JavaScript: saved, then "thank you"; staff get a short notice without the message', async () => {
      const before = smtp.mails.length;
      const r = await call('POST', '/contact', { form: good.contact(), headers: { Origin: base } });
      assert.equal(r.status, 303);
      assert.equal(r.headers.get('location'), '/contact?sent=1#ct-contact-done');
      const thanks = await call('GET', '/contact?sent=1');
      assert.match(thanks.data, /<div class="ct-alert ct-alert--ok" role="status" id="ct-contact-done"/);
      const notice = await waitForMail(before + 1);
      assert.ok(notice, `notice sent\n${log}`);
      assert.equal(notice.to, 'edu@example.edu', "the footer's first e-mail");
      assert.ok(notice.text.includes(`${base}/site#inbox`));
      assert.ok(!notice.text.includes('ขอรายละเอียดหลักสูตร') && !notice.text.includes('somchai@example.org'), 'what they wrote stays in the back office');
    });

    await check('Q&A through the API and anonymous feedback are saved', async () => {
      assert.deepEqual((await call('POST', '/api/messages/qa', { body: good.qa() })).data, { ok: true });
      assert.deepEqual((await call('POST', '/api/messages/feedback', { body: good.feedback() })).data, { ok: true });
    });

    await check('hidden field: a robot that fills it is thanked, and nothing is saved', async () => {
      const r = await call('POST', '/feedback', { form: { ...good.feedback(), website: 'http://spam.example', subject: 'ROBOT-SPAM' }, headers: { Origin: base } });
      assert.equal(r.status, 303);
      await asAdmin();
      const all = (await call('GET', '/api/site/messages')).data;
      assert.equal(all.total, 3);
      assert.ok(!all.messages.some((m) => m.subject === 'ROBOT-SPAM'));
    });

    await check('rate limit: one address may send only a few messages; the form keeps what was typed', async () => {
      assert.deepEqual((await call('POST', '/api/messages/qa', { body: { ...good.qa(), body: 'คำถามที่ห้า' } })).data, { ok: true }, 'the fifth is fine');
      const api = await call('POST', '/api/messages/qa', { body: good.qa() });
      assert.equal(api.status, 429);
      assert.equal(api.data.error, 'too_many_messages');
      assert.ok(Number(api.headers.get('retry-after')) > 0);
      const page = await call('POST', '/qa', { form: good.qa() });
      assert.equal(page.status, 429);
      assert.match(page.data, /ส่งบ่อยเกินไป/);
      assert.match(page.data, /value="สมหญิง"/);
    });

    await check('inbox: only people who edit the university pages; filters; opening marks read and is recorded', async () => {
      cookie = '';
      assert.equal((await call('GET', '/api/site/messages')).status, 401);
      await signIn('64000001', 'scholaryx-demo');
      assert.equal((await call('GET', '/api/site/messages')).status, 403);
      await signIn('staff-002', 'scholaryx-staff2');
      assert.equal((await call('GET', '/api/site/messages')).status, 403, 'staff of one faculty only');
      await asAdmin();
      const all = (await call('GET', '/api/site/messages')).data;
      assert.equal(all.total, 4);
      assert.equal(all.counts.new, 4);
      assert.equal(all.mail, true);
      assert.ok(all.messages.every((m) => m.ipHash === undefined), 'the address hash stays in the database');
      const qa = (await call('GET', '/api/site/messages?kind=qa')).data.messages;
      assert.equal(qa.length, 2);
      assert.ok(qa.every((m) => m.kind === 'qa' && m.name === 'สมหญิง ถามเก่ง'));
      qaId = qa.find((m) => m.body.startsWith('มีทุน')).id;
      const feedback = (await call('GET', '/api/site/messages?kind=feedback')).data.messages[0];
      assert.equal(feedback.name, '');
      assert.equal(feedback.category, 'complaint');
      const opened = (await call('GET', `/api/site/messages/${qaId}`)).data.message;
      assert.equal(opened.status, 'read');
      assert.equal((await call('GET', '/api/site/messages?status=new')).data.total, 3);
      assert.equal((await call('GET', '/api/site/messages/no-such-id')).status, 404);
      const history = (await call('GET', '/api/admin/audit')).data.entries;
      assert.ok(history.some((e) => e.action === 'message_read' && e.name === qaId));
    });

    await check('inbox: answering by e-mail and publishing on /qa, which never shows who asked', async () => {
      await asAdmin();
      const at = `/api/site/messages/${qaId}`;
      assert.equal((await call('POST', at, { body: { published: true } })).data.fields.published, 'answer_first');
      assert.equal((await call('POST', at, { body: { answer: '<b>ใช่</b>' } })).data.fields.answer, 'no_html');
      assert.equal((await call('POST', at, { body: { status: 'lost' } })).data.fields.status, 'bad_choice');
      const before = smtp.mails.length;
      const answered = await call('POST', at, { body: { answer: 'มีทุนเรียนดีและทุนขาดแคลนทุนทรัพย์\nสมัครได้ที่กองพัฒนานักศึกษา', notify: true } });
      assert.equal(answered.status, 200, JSON.stringify(answered.data));
      assert.equal(answered.data.message.status, 'answered');
      assert.equal(answered.data.message.answeredBy, 'วิชัย ดูแลระบบ');
      assert.equal(answered.data.emailed, true);
      const reply = await waitForMail(before + 1);
      assert.equal(reply.to, 'somying@example.org');
      assert.ok(reply.text.includes('มีทุนเรียนดีและทุนขาดแคลนทุนทรัพย์'), 'the answer itself');
      assert.equal((await call('GET', '/qa')).data.includes('มีทุนเรียนดี'), false, 'not shown until published');
      assert.equal((await call('POST', at, { body: { published: true } })).data.message.published, true);
      const page = (await call('GET', '/qa')).data;
      assert.match(page, /<ol class="ct-qa">/);
      assert.ok(page.includes('มีทุนการศึกษาสำหรับนักศึกษาปีหนึ่งไหมคะ') && page.includes('มีทุนเรียนดีและทุนขาดแคลนทุนทรัพย์<br>สมัครได้'));
      for (const secret of ['สมหญิง', 'ถามเก่ง', 'somying@example.org', '081 234 5678']) assert.ok(!page.includes(secret), `never shows ${secret}`);
      assert.match(page, /"@type":"FAQPage"/);
      const contactId = (await call('GET', '/api/site/messages?kind=contact')).data.messages[0].id;
      assert.equal((await call('POST', `/api/site/messages/${contactId}`, { body: { published: true } })).data.fields.published, 'qa_only');
      assert.equal((await call('POST', `/api/site/messages/${contactId}`, { body: { status: 'closed' } })).data.message.status, 'closed');
      const history = (await call('GET', '/api/admin/audit')).data.entries;
      for (const action of ['message_answered', 'message_answer_emailed', 'message_published', 'message_status']) assert.ok(history.some((e) => e.action === action), action);
      assert.ok(!JSON.stringify(history).includes('somying@example.org'), 'the history names messages by id only');
    });

    await check('inbox: a message can be deleted; a published one leaves /qa with it', async () => {
      await asAdmin();
      assert.equal((await call('POST', `/api/site/messages/${qaId}/delete`, { body: {} })).status, 200);
      assert.equal((await call('GET', `/api/site/messages/${qaId}`)).status, 404);
      assert.ok(!(await call('GET', '/qa')).data.includes('มีทุนเรียนดี'));
    });

    await check('contact settings: the map takes a Google Maps embed only, shown on /contact alone', async () => {
      await asAdmin();
      const field = async (body) => (await call('POST', '/api/site/contact', { body })).data.fields || {};
      assert.equal((await field({ map: 'https://evil.example/maps/embed?pb=1234567890' }))['contact.map'], 'bad_map');
      assert.equal((await field({ map: 'https://www.google.com/maps/embed?pb=1" onload="alert(1)' }))['contact.map'], 'bad_map');
      assert.equal((await field({ map: 'javascript:alert(1)' }))['contact.map'], 'bad_map');
      assert.equal((await field({ mapLink: 'https://evil.example/' }))['contact.mapLink'], 'bad_map_link');
      assert.equal((await field({ intro: { th: '<script>x</script>' } }))['contact.intro'], 'no_html');
      const embed = 'https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3875.5!2d100.5!3d13.75!2m3!1f0!2f0!3f0';
      const saved = await call('POST', '/api/site/contact', {
        body: { intro: { th: 'ยินดีให้บริการทุกวันทำการ', en: '' }, map: `<iframe src="${embed}" width="600" height="450" style="border:0;" allowfullscreen=""></iframe>`, categories: ['การรับสมัคร | Admissions', 'หอพัก | Dormitories'] },
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
      assert.equal(saved.data.contact.map, embed, 'the link is taken out of the pasted HTML');
      cookie = '';
      const page = await call('GET', '/contact');
      assert.match(page.data, /<iframe class="ct-map" src="https:\/\/www\.google\.com\/maps\/embed\?pb=[^"]+" title="[^"]+" loading="lazy"/);
      assert.match(page.data, /เปิดใน Google Maps/);
      assert.match(page.data, /ยินดีให้บริการทุกวันทำการ/);
      assert.match(page.headers.get('content-security-policy'), /frame-src https:\/\/www\.google\.com$/);
      assert.doesNotMatch((await call('GET', '/qa')).headers.get('content-security-policy'), /frame-src/, 'other pages may not hold frames');
      assert.match((await call('GET', '/qa')).data, /<option value="หอพัก">หอพัก<\/option>/, 'Q&A topics from the back office');
      await asAdmin();
      const settings = await call('POST', '/api/site/settings', { body: { menu: [{ name: { th: 'ข่าว', en: 'News' }, url: '/news' }] } });
      assert.equal(settings.data.settings.contact.map, embed, 'saving the other settings keeps the contact settings');
    });

    await check('faculty contacts: every published faculty or unit has a card on /contact with its page and contacts', async () => {
      await asAdmin();
      assert.equal((await call('POST', '/api/site/faculties', { body: { code: 'eng', kind: 'faculty', faculty: { th: 'คณะวิศวกรรมศาสตร์', en: 'Faculty of Engineering' } } })).status, 200);
      cookie = '';
      assert.doesNotMatch((await call('GET', '/contact')).data, /\/edu\/eng\//, 'not until it is published');
      await asAdmin();
      const saved = await call('POST', '/api/site/faculties/eng', {
        body: { published: true, blocks: [{ type: 'contact', title: 'ติดต่อ', phone: '0 2000 0000 ต่อ 100', email: 'eng@example.ac.th', website: '' }] },
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
      cookie = '';
      const page = (await call('GET', '/contact')).data;
      assert.match(page, /<h2 class="ct-h2" id="ct-units-title">ติดต่อคณะและหน่วยงาน<\/h2>/);
      assert.match(page, /<h4 class="ct-unit__name"><a href="\/edu\/eng\/">คณะวิศวกรรมศาสตร์<\/a><\/h4>/);
      assert.match(page, /<a href="tel:020000000">0 2000 0000 ต่อ 100<\/a>/, "from its page's contact block");
      assert.match(page, /href="mailto:eng@example\.ac\.th"/);
    });

    await check('faculty contacts: a site\'s own contact fields come first, read defensively', async () => {
      const contactPages = require('../../server/lib/contact-pages');
      const site = { folder: 'edu' };
      const base = { code: 'it', kind: 'faculty', faculty: { th: 'คณะไอที', en: 'IT' }, website: '', pages: [], blocks: [{ type: 'contact', phone: '02 999 9999', email: ['block@example.ac.th'], website: '' }] };
      const own = contactPages.unitOf(site, { ...base, contact: { phone: '02 111 1111', email: 'a@example.ac.th, not-an-email, b@example.ac.th?cc=x@evil', facebook: 'https://www.facebook.com/it.example', link: 'javascript:alert(1)' } });
      assert.equal(own.url, '/edu/it/', 'always the link to its own page');
      assert.equal(own.phone, '02 111 1111');
      assert.deepEqual(own.email, ['a@example.ac.th'], 'only plain addresses');
      assert.equal(own.facebook, 'https://www.facebook.com/it.example');
      assert.equal(own.link, '', 'https links only');
      const empty = contactPages.unitOf(site, { ...base, contact: { phone: '', email: '', facebook: '', link: '' } });
      assert.equal(empty.phone, '02 999 9999', 'empty fields fall back to the contact block');
      assert.deepEqual(empty.email, ['block@example.ac.th']);
      const none = contactPages.unitOf(site, { ...base, blocks: [], contact: undefined });
      assert.deepEqual([none.phone, none.email, none.facebook, none.link], ['', [], '', '']);
    });

    await check('contact pages: with the university pages or the contact messages off, they are not found', async () => {
      for (const changes of [{ website: false }, { website: true, messages: false }]) {
        await asAdmin();
        assert.equal((await call('POST', '/api/admin/features', { body: { changes, password: 'scholaryx-admin' } })).status, 200);
        cookie = '';
        assert.equal((await call('GET', '/contact')).status, 404);
        assert.equal((await call('POST', '/api/messages/contact', { body: good.contact() })).status, 404);
      }
      await asAdmin();
      assert.equal((await call('POST', '/api/admin/features', { body: { changes: { website: true, messages: true }, password: 'scholaryx-admin' } })).status, 200);
      cookie = '';
      assert.equal((await call('GET', '/contact')).status, 200);
    });
  } finally {
    server.kill();
    smtp.server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { messageChecks };
