'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');

const PASSWORD = 'Export-check-pass-2031!';
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const idem = () => crypto.randomBytes(18).toString('hex');

function unzip(buf) {
  const out = new Map();
  let at = 0;
  while (at + 30 <= buf.length && buf.readUInt32LE(at) === 0x04034b50) {
    const method = buf.readUInt16LE(at + 8);
    const size = buf.readUInt32LE(at + 18);
    const nameLen = buf.readUInt16LE(at + 26);
    const extra = buf.readUInt16LE(at + 28);
    const name = buf.subarray(at + 30, at + 30 + nameLen).toString('utf8');
    const data = buf.subarray(at + 30 + nameLen + extra, at + 30 + nameLen + extra + size);
    out.set(name, (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8'));
    at += 30 + nameLen + extra + size;
  }
  return out;
}

async function exportWorld(root, opts = {}) {
  const { examWorld } = require('./exams');
  const w = await examWorld(root, opts);
  const { db, ids } = w;
  const { hashPassword } = require('../../server/lib/password');
  const hash = await hashPassword(PASSWORD);
  for (const k of ['student', 'student2', 'student3']) await db.updateUser(ids[k], { passwordHash: hash });
  const ctx = { ...w.ctx, auth: { listSessions: () => [] }, jobs: null, noticeSources: [], siteMode: 'real' };
  const DX = require('../../server/lib/data-export');
  const x = DX.forCtx(ctx);
  let offset = 0;
  x.clock = () => Date.now() + offset;
  const clock = { add: (ms) => { offset += ms; }, reset: () => { offset = 0; } };
  const routes = [];
  const fakeRoute = (method, pattern, handler, options = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/[.]/g, '\\.').replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, pattern, re, keys, handler, options });
  };
  require('../../server/api/data-export').register(fakeRoute, ctx);
  const call = async (method, url, { user = null, body = undefined } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const res = {
      statusCode: 200, headers: {}, body: null,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      writeHead(s, h) { this.statusCode = s; for (const [k, v] of Object.entries(h || {})) this.headers[k.toLowerCase()] = v; },
      end(b) { this.body = b; },
    };
    try {
      const out = await r.handler({ req: { headers: {}, socket: {} }, res, user, body, params, query: q({}) });
      return { out, status: res.statusCode, res, options: r.options };
    } catch (err) {
      return { err, status: err.status, code: err.code, res };
    }
  };
  const ask = async (who, key = idem()) => call('POST', '/api/data-export/me', { user: await w.user(who), body: { idemKey: key } });
  const build = () => x.runBuild();
  const fileOf = (row) => x.area.pathOf(row.userId, row.fileId);
  return { ...w, ctx, x, DX, clock, routes, call, ask, build, fileOf };
}

async function dataExportChecks({ check, root }) {
  const w = await exportWorld(root);
  const { x, db, ids, user, call, ask, build, clock, audits, off, fileOf } = w;
  const { csvOf } = require('../../server/lib/data-export/build');
  try {
    await w.section('EX101', { students: ['student', 'student2', 'student3'] });

    await check('data export: a student sees the parts of systems that are on, asks once, gets 201 queued, the same idemKey gives the same copy, a second ask is 409 export_active, other body fields are 400', async () => {
      const me = (await call('GET', '/api/data-export/me', { user: await user('student') })).out;
      assert.equal(me.current, null);
      const keys = me.sections.map((s) => s.key);
      for (const k of ['account', 'signIns', 'grades', 'fees', 'feedback', 'views']) assert.ok(keys.includes(k), k);
      assert.ok(keys.includes('privacy'), 'the privacy part is present while the privacy system is on');
      off.add('privacy');
      try {
        const offKeys = (await call('GET', '/api/data-export/me', { user: await user('student') })).out.sections.map((s) => s.key);
        assert.ok(!offKeys.includes('privacy'), 'the privacy part is absent while the privacy system is off');
      } finally {
        off.delete('privacy');
      }
      assert.equal(me.confirmWith, 'password');
      const key = idem();
      const first = await ask('student', key);
      assert.equal(first.status, 201);
      assert.equal(first.out.export.status, 'queued');
      assert.equal(first.res.headers['cache-control'], 'no-store');
      const again = await ask('student', key);
      assert.equal(again.status, 200);
      assert.equal(again.out.export.id, first.out.export.id);
      const second = await ask('student');
      assert.deepEqual([second.status, second.code], [409, 'export_active']);
      const bad = await call('POST', '/api/data-export/me', { user: await user('student2'), body: { idemKey: idem(), sections: ['grades'] } });
      assert.deepEqual([bad.status, bad.code], [400, 'invalid_fields']);
      assert.equal(await db.countDataExports({ userId: ids.student }), 1);
      const audit = audits.find((a) => a.action === 'data_export_requested');
      assert.equal(audit.name, first.out.export.id, 'the history line names the export id only');
    });

    await check('data export: the build job makes a ready copy sealed at rest under step10/exports/<owner>/ with a README in both languages, a manifest and a JSON and a CSV per part', async () => {
      const r = await build();
      assert.deepEqual([r.built, r.status], [1, 'ready']);
      const row = await db.latestDataExport({ userId: ids.student });
      assert.equal(row.status, 'ready');
      assert.ok(/^dxf_[a-f0-9]{32}$/.test(row.fileId));
      assert.ok(/^[a-f0-9]{64}$/.test(row.sha256));
      assert.equal(Date.parse(row.expiresAt) - Date.parse(row.readyAt) >= 7 * DAY - 5000, true);
      const file = fileOf(row);
      assert.ok(file.startsWith(path.join(w.settings.privateDir, 'step10', 'exports', ids.student) + path.sep));
      const raw = fs.readFileSync(file);
      assert.equal(raw.subarray(0, 5).toString(), 'SCXE1', 'sealed with the files key');
      assert.ok(!raw.includes(Buffer.from('README')), 'no plain text at rest');
      if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      const files = unzip(require('../../server/lib/vault').open('files', raw));
      assert.ok(files.has('README.txt') && files.has('manifest.json'));
      const readme = files.get('README.txt');
      assert.ok(readme.includes('Never included') && readme.includes('ไม่รวมไว้เสมอ'));
      const manifest = JSON.parse(files.get('manifest.json'));
      assert.equal(manifest.exportId, row.id);
      for (const s of manifest.sections.filter((y) => y.included)) assert.ok(files.has(`${s.key}.json`) && files.has(`${s.key}.csv`), s.key);
      const account = JSON.parse(files.get('account.json'));
      assert.equal(account.id, ids.student);
      assert.ok(!('passwordHash' in account));
      for (const text of files.values()) assert.ok(!text.includes('$scrypt') && !text.includes('passwordHash'), 'no password hash');
    });

    await check('data export: download needs the password, answers an attachment with no-store, at most 3 times, then 409 downloads_used; audit has the export id only', async () => {
      const row = await db.latestDataExport({ userId: ids.student });
      const url = `/api/data-export/me/${row.id}/download`;
      const none = await call('POST', url, { user: await user('student'), body: {} });
      assert.ok(none.status >= 400 && none.status < 500, String(none.status));
      const wrong = await call('POST', url, { user: await user('student'), body: { password: 'not-it' } });
      assert.deepEqual([wrong.status, wrong.code], [400, 'wrong_password']);
      assert.equal((await db.getDataExport(row.id)).downloads, 0, 'a refused proof uses no download');
      const other = await call('POST', url, { user: await user('student2'), body: { password: PASSWORD } });
      assert.equal(other.status, 404, 'another person cannot download it');
      for (let i = 0; i < 3; i += 1) {
        const ok = await call('POST', url, { user: await user('student'), body: { password: PASSWORD } });
        assert.equal(ok.status, 200, `${ok.status} ${ok.code}`);
        assert.ok(/^attachment;/.test(ok.res.headers['content-disposition']));
        assert.ok(/no-store/.test(ok.res.headers['cache-control']));
        assert.equal(ok.res.headers['content-type'], 'application/zip');
        assert.equal(crypto.createHash('sha256').update(ok.res.body).digest('hex'), row.sha256);
      }
      const fourth = await call('POST', url, { user: await user('student'), body: { password: PASSWORD } });
      assert.deepEqual([fourth.status, fourth.code], [409, 'downloads_used']);
      const lines = audits.filter((a) => a.action === 'data_export_downloaded');
      assert.equal(lines.length, 3);
      assert.ok(lines.every((a) => a.name === row.id));
      assert.equal((await call('POST', '/api/data-export/me/dx_bad/download', { user: await user('student'), body: { password: PASSWORD } })).status, 404);
    });

    await check('data export: once a day — after the copy is used up a new ask within 24 hours is 429 once_a_day, after 24 hours it works', async () => {
      const row = await db.latestDataExport({ userId: ids.student });
      await db.saveDataExport({ ...row, status: 'expired', fileId: null }, { expectedVersion: row.version });
      const soon = await ask('student');
      assert.deepEqual([soon.status, soon.code], [429, 'once_a_day']);
      assert.ok(soon.err.retryAfter > 0);
      assert.ok((await call('GET', '/api/data-export/me', { user: await user('student') })).out.nextAt);
      clock.add(DAY + 60e3);
      try {
        const later = await ask('student');
        assert.equal(later.status, 201);
      } finally {
        clock.reset();
      }
    });

    await check('data export: cleanup marks copies past their 7 days expired and deletes the sealed file', async () => {
      await build();
      const row = await db.latestDataExport({ userId: ids.student });
      assert.equal(row.status, 'ready');
      const file = fileOf(row);
      assert.ok(fs.existsSync(file));
      assert.deepEqual(await x.runCleanup(), { expired: 0 });
      clock.add(8 * DAY);
      try {
        assert.deepEqual(await x.runCleanup(), { expired: 1 });
      } finally {
        clock.reset();
      }
      const after = await db.getDataExport(row.id);
      assert.deepEqual([after.status, after.fileId], ['expired', null]);
      assert.ok(!fs.existsSync(file), 'the file is deleted');
      const dl = await call('POST', `/api/data-export/me/${row.id}/download`, { user: await user('student'), body: { password: PASSWORD } });
      assert.deepEqual([dl.status, dl.code], [409, 'not_ready']);
    });

    await check('data export: a copy over the size limit fails with too_large, keeps no file and tells the person', async () => {
      const made = await ask('student2');
      assert.equal(made.status, 201);
      x.maxBytes = 100;
      try {
        const r = await build();
        assert.deepEqual([r.status, r.error], ['failed', 'too_large']);
      } finally {
        x.maxBytes = undefined;
      }
      const row = await db.latestDataExport({ userId: ids.student2 });
      assert.deepEqual([row.status, row.error, row.fileId], ['failed', 'too_large', null]);
      assert.ok(!fs.existsSync(path.join(w.settings.privateDir, 'step10', 'exports', ids.student2)) || !fs.readdirSync(path.join(w.settings.privateDir, 'step10', 'exports', ids.student2)).length);
      const notes = await x.noticesFor(await user('student2'), Date.now() - HOUR);
      assert.deepEqual(notes.map((n) => [n.kind, n.href]), [['data_export_failed', '/privacy#export']]);
      assert.deepEqual(Object.keys(notes[0]).sort(), ['at', 'href', 'kind', 'title']);
      const me = (await call('GET', '/api/data-export/me', { user: await user('student2') })).out;
      assert.deepEqual([me.current.status, me.current.error], ['failed', 'too_large']);
    });

    await check('data export: a section that throws is named as not included with its code, a section that times out too, and the copy is still made', async () => {
      const S = require('../../server/lib/data-export/sections');
      const { buildZip } = require('../../server/lib/data-export/build');
      S.defineSection({ key: 'zzCheckBroken', name: { en: 'Broken check part', th: 'ส่วนทดสอบที่เสีย' }, collect: async () => { throw Object.assign(new Error('x'), { code: 'planted_failure' }); } });
      S.defineSection({ key: 'zzCheckSlow', name: { en: 'Slow check part', th: 'ส่วนทดสอบที่ช้า' }, collect: () => new Promise(() => {}) });
      let out;
      try {
        out = await buildZip(w.ctx, await user('student3'), ['account', 'zzCheckBroken', 'zzCheckSlow'], { sectionMs: 50 });
      } finally {
        S.dropSection('zzCheckBroken');
        S.dropSection('zzCheckSlow');
      }
      assert.deepEqual(out.included, ['account']);
      assert.deepEqual(out.missing, [{ key: 'zzCheckBroken', code: 'planted_failure' }, { key: 'zzCheckSlow', code: 'section_timeout' }]);
      const readme = unzip(out.zip).get('README.txt');
      assert.ok(readme.includes('zzCheckBroken: Broken check part (planted_failure)'));
      assert.ok(readme.includes('zzCheckSlow: ส่วนทดสอบที่ช้า (section_timeout)'));
    });

    await check('data export: issued documents list own, not revoked, not hidden documents with their verify codes only, across pages', async () => {
      const S = require('../../server/lib/data-export/sections');
      const me = await user('student');
      const doc = (i, over = {}) => ({ id: `doc_${i}`, code: `CODE${i}`, templateKey: 'transcript', title: { en: 'T', th: 'T' }, lang: 'en', issuedAt: '2030-01-01T00:00:00.000Z', subjectUserId: ids.student, snapshot: 'MARKER-SNAPSHOT', ...over });
      const all = [...Array.from({ length: 150 }, (_, i) => doc(i)), doc('revoked', { revokedAt: '2030-02-01T00:00:00.000Z' }), doc('hidden'), doc('other', { subjectUserId: ids.student2 })];
      const fakeDb = { listIssuedDocuments: async ({ subjectUserId, limit, offset }) => all.filter((d) => d.subjectUserId === subjectUserId || d.id === 'doc_other').slice(offset, offset + Math.min(limit, 60)) };
      const docgen = { hiddenFrom: async (d) => d.id === 'doc_hidden' };
      const section = S.get('documents');
      assert.equal(section.ready({ ...w.ctx, db: fakeDb, docgen }), true);
      assert.equal(section.ready(w.ctx), false, 'absent without the document generator');
      const out = (await section.collect({ ...w.ctx, db: fakeDb, docgen }, me)).json.items;
      assert.equal(out.length, 150);
      assert.ok(out.every((d) => /^CODE\d+$/.test(d.code) && !('snapshot' in d)));
    });

    await check('data export: CSV cells that start like a formula get an apostrophe, as imports do (name, JSON table and rows/columns)', async () => {
      const evil = '=HYPERLINK("https://example.org","x")';
      await db.updateUser(ids.student3, { name: evil });
      const { buildZip } = require('../../server/lib/data-export/build');
      const files = unzip((await buildZip(w.ctx, await user('student3'), ['account'])).zip);
      assert.ok(files.get('account.csv').includes(`"'=HYPERLINK(""https://example.org"",""x"")"`), files.get('account.csv'));
      assert.ok(!/(^|,)"=/m.test(files.get('account.csv')));
      assert.equal(JSON.parse(files.get('account.json')).name, evil, 'the JSON keeps the text as it is');
      const table = csvOf({ json: { items: [{ a: '+1+1', b: '-2', c: '@SUM(A1)', d: '\tx' }] } });
      for (const cell of ['"\'+1+1"', '"\'-2"', '"\'@SUM(A1)"', '"\'\tx"']) assert.ok(table.includes(cell), cell);
      const rows = csvOf({ rows: [{ at: '=1+1' }], columns: ['at'] });
      assert.ok(rows.includes('"\'=1+1"'));
    });

    await check('data export: an inactive or held account cannot ask or download (404), has no session key and no part', async () => {
      w.access.useHolds((u) => (u && u.id === ids.student3 ? Date.now() + DAY : 0));
      try {
        const held = await user('student3');
        assert.equal((await ask('student3')).status, 404);
        assert.equal((await call('GET', '/api/data-export/me', { user: held })).status, 404);
        assert.equal(x.session(held).use, false);
        await assert.rejects(w.DX.prepareFor(w.ctx, { userId: ids.student3, by: await user('admin') }), (e) => e.status === 404);
      } finally {
        w.access.useHolds(null);
      }
      await db.updateUser(ids.student3, { active: false });
      try {
        const gone = await user('student3');
        assert.equal((await ask('student3')).status, 404);
        assert.equal(x.session(gone).use, false);
      } finally {
        await db.updateUser(ids.student3, { active: true });
      }
      assert.equal(x.session(await user('student3')).use, true);
    });

    await check('data export: prepareFor (privacy office) makes a copy for the person, audited with ids, and obeys the daily limit; without an acting user it is 404', async () => {
      const officer = await user('admin');
      const out = await w.DX.prepareFor(w.ctx, { userId: ids.student3, by: officer });
      assert.equal(out.export.status, 'queued');
      assert.equal(out.export.byOffice, true);
      const row = await db.getDataExport(out.export.id);
      assert.deepEqual([row.userId, row.preparedBy], [ids.student3, ids.admin]);
      const line = audits.find((a) => a.action === 'data_export_prepared');
      assert.equal(line.name, `${row.id} for=${ids.student3}`);
      await assert.rejects(w.DX.prepareFor(w.ctx, { userId: ids.student3, by: officer }), (e) => e.status === 409 && e.code === 'export_active');
      await db.saveDataExport({ ...row, status: 'failed', error: 'interrupted' }, { expectedVersion: row.version });
      await assert.rejects(w.DX.prepareFor(w.ctx, { userId: ids.student3, by: officer }), (e) => e.status === 429 && e.code === 'once_a_day');
      await assert.rejects(w.DX.prepareFor(w.ctx, { userId: ids.student3 }), (e) => e.status === 404);
      await assert.rejects(w.DX.prepareFor(w.ctx, { userId: 'no-such-user', by: officer }), (e) => e.status === 404);
      assert.equal(typeof require('../../server/lib/data-export').prepareFor, 'function');
    });

    await check('data export: a build left half done for 15 minutes is marked failed (interrupted), and the json adapter refuses a second open copy', async () => {
      const made = await db.saveDataExport({ id: `dx_${crypto.randomUUID()}`, userId: ids.teacher, status: 'building', sections: ['account'], createdAt: new Date().toISOString(), downloads: 0 }, { expectedVersion: 0 });
      await assert.rejects(db.saveDataExport({ id: `dx_${crypto.randomUUID()}`, userId: ids.teacher, status: 'queued', sections: [], createdAt: new Date().toISOString() }, { expectedVersion: 0 }),
        (e) => e.code === 'SCX_CONFLICT' && e.field === 'export_active');
      clock.add(20 * 60e3);
      try {
        await build();
      } finally {
        clock.reset();
      }
      const after = await db.getDataExport(made.id);
      assert.deepEqual([after.status, after.error], ['failed', 'interrupted']);
    });

    await check('data export: switched off = gone — no session key, no parts, no notices, the jobs skip, data stays; a part of a system that is off is absent', async () => {
      off.add('fees');
      try {
        assert.ok(!x.liveSections().some((s) => s.key === 'fees'));
      } finally {
        off.delete('fees');
      }
      assert.ok(x.liveSections().some((s) => s.key === 'fees'));
      assert.equal(x.sections.get('signIns').feature, 'signInStats');
      assert.ok(x.liveSections().some((s) => s.key === 'signIns'));
      off.add('signInStats');
      try {
        assert.ok(!x.liveSections().some((s) => s.key === 'signIns'), 'the sign-in history part is absent while sign-in history is off');
      } finally {
        off.delete('signInStats');
      }
      const before = await db.countDataExports({});
      off.add('dataExport');
      try {
        assert.equal(x.on(), false);
        assert.equal(x.session(await user('student')).use, false);
        assert.deepEqual(await x.noticesFor(await user('student2'), 0), []);
        assert.deepEqual(await x.runBuild(), { skipped: 'off' });
        assert.equal((await call('GET', '/api/data-export/me', { user: await user('student') })).status, 404);
        assert.equal((await ask('student2')).status, 404);
      } finally {
        off.delete('dataExport');
      }
      assert.equal(await db.countDataExports({}), before, 'data stays');
      assert.ok(w.routes.every((r) => r.options.feature === 'dataExport'), 'every route carries the feature, so the router answers 404 before any rights check');
      assert.ok(w.routes.find((r) => r.pattern.endsWith('/download')).options.download, 'the download route counts against the download limit');
      const made = [];
      const jobs = { has: (n) => made.some((j) => j.name === n), every: (name, o) => made.push({ name, ...o }) };
      require('../../server/lib/data-export/jobs').registerJobs({ ...w.ctx, jobs });
      assert.deepEqual(made, [{ name: 'dataexport.build', minutes: 2, feature: 'dataExport' }, { name: 'dataexport.cleanup', minutes: 60, feature: 'dataExport' }]);
      for (const j of made) assert.match(j.name, /^[a-z][a-z0-9_-]{0,39}(\.[a-z0-9][a-z0-9_-]{0,39}){0,2}$/, 'a name the job runner accepts');
    });
  } finally {
    w.cleanup();
  }
}

async function dataExportScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const students = Math.max(1000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000);
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const counted = async (fn) => {
    const orig = pg.Pool.prototype.query;
    let n = 0;
    pg.Pool.prototype.query = function counting(...a) {
      n += 1;
      return orig.apply(this, a);
    };
    try {
      return { out: await fn(), n };
    } finally {
      pg.Pool.prototype.query = orig;
    }
  };
  try {
    await check(`data export scale (postgres): ${students} people × 3 copies — latest, claim, expiry list and counts are one query each`, async () => {
      await client.query(`INSERT INTO scx_data_exports (id, user_id, status, sections, created_at, updated_at, ready_at, expires_at, downloads, version)
        SELECT 'dx_' || $1 || '_' || u || '_' || k, $1 || 'u' || u, CASE WHEN k = 2 THEN 'ready' ELSE 'expired' END, '["account"]'::jsonb,
          now() - ((3 - k) || ' days')::interval, now(), now() - ((3 - k) || ' days')::interval,
          CASE WHEN k = 2 AND u % 10 = 0 THEN now() - interval '1 hour' ELSE now() + interval '5 days' END, 0, 1
        FROM generate_series(1, $2::int) u, generate_series(0, 2) k`, [tag, students]);
      await client.query(`INSERT INTO scx_data_exports (id, user_id, status, sections, created_at, updated_at, downloads, version)
        SELECT 'dx_' || $1 || '_q' || n, $1 || 'q' || n, 'queued', '[]'::jsonb, timestamptz '2000-01-01' + (n || ' seconds')::interval, now(), 0, 1 FROM generate_series(1, 5) n`, [tag]);
      await client.query('ANALYZE scx_data_exports');
      const latest = await counted(() => db.latestDataExport({ userId: `${tag}u7` }));
      assert.deepEqual([latest.n, latest.out.status], [1, 'ready']);
      const claim = await counted(() => db.claimDataExport());
      assert.deepEqual([claim.n, claim.out.id, claim.out.status], [1, `dx_${tag}_q1`, 'building']);
      const due = await counted(() => db.listDataExports({ statuses: ['ready'], expiresBefore: new Date().toISOString(), limit: 200 }));
      assert.equal(due.n, 1);
      assert.ok(due.out.length === 200 && due.out.every((r) => r.id.startsWith(`dx_${tag}_`)));
      const total = await counted(() => db.countDataExports({ statuses: ['ready'], expiresBefore: new Date().toISOString() }));
      assert.deepEqual([total.n, total.out >= students / 10], [1, true]);
      const take = await counted(() => db.takeDataExportDownload({ id: `dx_${tag}_7_2`, userId: `${tag}u7`, at: new Date().toISOString() }));
      assert.deepEqual([take.n, take.out.downloads], [1, 1]);
      await assert.rejects(db.saveDataExport({ id: `dx_${tag}_dup`, userId: `${tag}u7`, status: 'queued', sections: [] }, { expectedVersion: 0 }), (e) => e.code === 'SCX_CONFLICT' && e.field === 'export_active');
    });
  } finally {
    await client.query('DELETE FROM scx_data_exports WHERE id LIKE $1', [`dx_${tag}_%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { dataExportChecks, dataExportScaleChecks, exportWorld, unzip, PASSWORD };
