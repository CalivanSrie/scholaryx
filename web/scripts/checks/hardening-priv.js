'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function privDbs(root) {
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-zpriv-'));
  const list = [{ name: 'json', db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root }) }];
  const url = process.env.SCX_DB_ADAPTER === 'postgres' ? process.env.SCX_DB_URL : '';
  if (url) list.push({ name: 'postgres', db: await require('../../server/db/adapters/postgres')({ url }) });
  return { list, done: async () => { for (const x of list) if (x.db.close) await x.db.close().catch(() => {}); fs.rmSync(tmp, { recursive: true, force: true }); } };
}

const GOOGLE_FONTS = /fonts\.googleapis\.com|fonts\.gstatic\.com/;

async function hardeningPrivChecks({ check, root }) {
  await check('privacy hardening: no page sends visitors to Google Fonts; the fonts come from this site, with their licence, and the page rules allow no other font or style host', async () => {
    const views = fs.readdirSync(path.join(root, 'views')).filter((f) => f.endsWith('.html'));
    assert.ok(views.length > 20);
    const sources = [...views.map((f) => path.join(root, 'views', f)), path.join(root, 'server/lib/landing-page.js'), path.join(root, 'server/lib/error-page.js'), path.join(root, 'server/lib/security.js')];
    for (const f of sources) assert.ok(!GOOGLE_FONTS.test(fs.readFileSync(f, 'utf8')), `${path.relative(root, f)} loads Google Fonts`);
    for (const f of views) assert.ok(fs.readFileSync(path.join(root, 'views', f), 'utf8').includes('<link rel="stylesheet" href="/css/base/fonts.css">'), `${f} has the fonts`);
    const css = fs.readFileSync(path.join(root, 'public/css/base/fonts.css'), 'utf8');
    const urls = [...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
    assert.equal(urls.length, 16);
    for (const u of urls) {
      assert.match(u, /^\/assets\/fonts\/[a-z0-9-]+\.woff2$/);
      assert.equal(fs.readFileSync(path.join(root, 'public', u)).subarray(0, 4).toString('latin1'), 'wOF2', u);
    }
    for (const family of ['IBM Plex Sans Thai', 'Plus Jakarta Sans']) assert.ok(css.includes(`font-family: '${family}'`), family);
    for (const f of ['OFL-IBM-Plex-Sans-Thai.txt', 'OFL-Plus-Jakarta-Sans.txt']) assert.match(fs.readFileSync(path.join(root, 'public/assets/fonts', f), 'utf8'), /SIL Open Font License/);
    const { applySecurityHeaders } = require('../../server/lib/security');
    const headers = {};
    applySecurityHeaders({ setHeader: (k, v) => { headers[k] = v; } }, { secureCookies: false });
    const csp = headers['Content-Security-Policy'];
    assert.match(csp, /(^|; )style-src 'self'(;|$)/);
    assert.match(csp, /(^|; )font-src 'self'(;|$)/);
  });

  await check('privacy hardening: signing out tells the browser to clear what this site keeps in it (Clear-Site-Data "storage"), for accounts and for applicants', async () => {
    const { startServer, send } = require('./fuzz-server');
    const { testPort } = require('../lib/ports');
    const server = await startServer({ root, port: await testPort(), env: { SCX_JOBS: '0' } });
    try {
      const out = await send(server.port, { method: 'POST', path: '/api/auth/logout', body: {}, headers: { 'Content-Type': 'application/json' }, timeout: 30000 });
      assert.ok(out.status < 300, `${out.status}`);
      assert.equal(out.headers['clear-site-data'], '"storage"');
      const page = await send(server.port, { path: '/login', timeout: 30000 });
      assert.equal(page.status, 200);
      assert.ok(!GOOGLE_FONTS.test(page.text) && !GOOGLE_FONTS.test(page.headers['content-security-policy'] || ''), 'the sign-in page loads nothing from Google Fonts');
      const font = await send(server.port, { path: '/assets/fonts/ibm-plex-sans-thai-thai-400-normal.woff2', timeout: 30000 });
      assert.equal(font.status, 200);
      assert.equal(font.headers['content-type'], 'font/woff2');
    } finally {
      await server.stop();
    }
    const apply = fs.readFileSync(path.join(root, 'server/api/apply.js'), 'utf8');
    const signOut = apply.slice(apply.indexOf("'/api/apply/sign-out'"), apply.indexOf("'/api/apply/me'"));
    assert.match(signOut, /res\.setHeader\('Clear-Site-Data', '"storage"'\)/);
  });

  await check('privacy hardening: the consent to keep sensitive record data stores which wording the student saw (a version of the English and Thai text), as well as when', async () => {
    const C = require('../../server/lib/records/consent');
    const v = C.wordingVersion();
    assert.match(v, /^[0-9a-f]{16}$/);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-zpriv-i18n-'));
    try {
      for (const lang of ['en', 'th']) fs.copyFileSync(path.join(root, 'public/i18n', `${lang}.json`), path.join(tmp, `${lang}.json`));
      assert.equal(C.wordingVersion(tmp), v);
      const en = JSON.parse(fs.readFileSync(path.join(tmp, 'en.json'), 'utf8'));
      en['recpage.consent'] = `${en['recpage.consent']} Changed.`;
      fs.writeFileSync(path.join(tmp, 'en.json'), JSON.stringify(en));
      assert.notEqual(C.wordingVersion(tmp), v, 'another wording is another version');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    const saved = [];
    const record = { exists: true, version: 1, values: {}, consent: null };
    const store = {
      readRecord: async () => record,
      writeRecord: async (student, edit, consent) => { saved.push(consent); record.consent = consent; return record; },
      addHistory: async () => {},
    };
    const consent = C.createConsent({ db: { listRecordChanges: async () => [] }, evidence: null, store, closeCase: async () => {} });
    await consent.set({ id: 's1' }, true);
    assert.equal(saved[0].given, true);
    assert.equal(saved[0].wording, v);
    assert.ok(Date.parse(saved[0].at) > 0);
    assert.deepEqual(C.consentView(record), { sensitive: true, at: saved[0].at, wording: v });
    await consent.set({ id: 's1' }, false);
    assert.equal(saved[1].given, false);
    assert.equal(saved[1].wording, v);
    assert.equal(C.consentView({ consent: { given: true, at: '2030-01-01T00:00:00.000Z' } }).wording, null, 'a consent from before keeps no version');
  });

  await check('privacy hardening: the retention kind for the public pages\' messages is listed in the contract and offered only with its adapter methods', async () => {
    const K = require('../../server/lib/retention/kinds');
    const kind = K.get('siteMessages');
    assert.ok(kind);
    assert.deepEqual([kind.feature, kind.action, kind.minDays, kind.maxDays, kind.defaultDays], ['messages', 'anonymise', 90, 3650, 365]);
    const contract = fs.readFileSync(path.join(root, 'server/db/CONTRACT.md'), 'utf8');
    for (const m of kind.methods) assert.ok(contract.includes(`${m}(`), m);
  });

  const dbs = await privDbs(root);
  try {
    for (const { name, db } of dbs.list) {
      await check(`privacy hardening (${name}): retention removes the name, email, phone and address hash of answered or closed messages from the public pages after the period, keeps the text and answer, and leaves open or recent messages alone`, async () => {
        const K = require('../../server/lib/retention/kinds');
        const kind = K.get('siteMessages');
        const tag = `zp${Date.now().toString(36)}`;
        const at = (d) => new Date(Date.parse('2030-01-01T00:00:00Z') + d * 864e5).toISOString();
        const make = (id, status, createdAt, answeredAt = null, extra = {}) => db.createMessage({
          id: `${tag}-${id}`, kind: 'contact', category: '', name: `Visitor ${id}`, email: `${id}@example.org`, phone: '+66 2 000 0000', subject: `Subject ${id}`, body: `Body ${id}`,
          status, answer: answeredAt ? `Answer ${id}` : '', answeredBy: answeredAt ? 'Staff' : '', answeredAt, published: false, ipHash: `hash-${id}`, createdAt, ...extra,
        });
        await make('old-answered', 'answered', at(0), at(5));
        await make('old-closed', 'closed', at(1));
        await make('old-new', 'new', at(2));
        await make('old-read', 'read', at(3));
        await make('late-answer', 'answered', at(4), at(200));
        await make('recent', 'closed', at(150));
        await make('blank', 'closed', at(6), null, { name: '', email: '', phone: '', ipHash: '' });
        const before = at(100);
        const mine = async () => (await db.listMessages({ limit: 500 })).filter((m) => m.id.startsWith(tag));
        const others = (await db.listMessages({ limit: 500 })).filter((m) => !m.id.startsWith(tag) && ['answered', 'closed'].includes(m.status) && Date.parse(m.answeredAt || m.createdAt) < Date.parse(before) && (m.name || m.email || m.phone || m.ipHash)).length;
        assert.equal(await kind.count({ db, before }), 2 + others);
        assert.equal(await kind.purge({ db, before, limit: 1 }), 1, 'the limit holds');
        assert.equal(await kind.purge({ db, before, limit: 1000 }), 1 + others);
        assert.equal(await kind.count({ db, before }), 0);
        assert.equal(await kind.purge({ db, before, limit: 1000 }), 0, 'a second run changes nothing');
        const byId = new Map((await mine()).map((m) => [m.id.slice(tag.length + 1), m]));
        for (const id of ['old-answered', 'old-closed']) {
          const m = byId.get(id);
          assert.deepEqual([m.name, m.email, m.phone, m.ipHash], ['', '', '', ''], id);
          assert.deepEqual([m.subject, m.body, m.status], [`Subject ${id}`, `Body ${id}`, id === 'old-answered' ? 'answered' : 'closed'], id);
        }
        assert.equal(byId.get('old-answered').answer, 'Answer old-answered');
        for (const id of ['old-new', 'old-read', 'late-answer', 'recent']) assert.equal(byId.get(id).email, `${id}@example.org`, `${id} is kept`);
        for (const m of await mine()) await db.deleteMessage(m.id);
      });
    }
  } finally {
    await dbs.done();
  }
}

module.exports = { hardeningPrivChecks };
