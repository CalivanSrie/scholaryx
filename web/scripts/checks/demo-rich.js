// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { testPort, waitForServer } = require('../lib/ports');
const { hasShowSite, showCheck } = require('../lib/show-site');
const { setEnv } = require('./site-host-fixes');

const STUDENT = { identifier: '64000001', password: 'scholaryx-demo' };
const TEACHER = { identifier: 'teacher-001', password: 'scholaryx-teacher' };

function envFor(data, port) {
  const d = (p) => path.join(data, p);
  return {
    PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, NODE_PATH: process.env.NODE_PATH || '',
    SCX_NO_DOTENV: '1', SCX_SITE_MODE_LOCK: 'demo', HOST: '127.0.0.1', PORT: String(port),
    SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: d('db/db.json'), SCX_PRIVATE_DIR: d('private'), SCX_UPLOAD_DIR: d('uploads'),
    SCX_SITE_DIR: d('site'), SCX_FORMS_DIR: d('files'), SCX_BACKUP_DIR: d('backups'), SCX_SMTP_URL: '', SCX_JOBS: '0',
    ...(process.env.SCX_SITE_DRAFT ? { SCX_SITE_DRAFT: process.env.SCX_SITE_DRAFT } : {}),
  };
}

async function startDemo(root, data) {
  const port = await testPort(undefined);
  let log = '';
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env: envFor(data, port), stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (b) => { log += b; });
  child.stderr.on('data', (b) => { log += b; });
  const base = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((r) => child.once('exit', r));
    child.kill('SIGTERM');
    await gone;
  };
  try {
    await waitForServer(child, port, () => log, { tries: 3000 });
  } catch (err) {
    await stop();
    throw err;
  }
  const get = async (url, cookie = '') => {
    const r = await fetch(`${base}${url}`, { headers: { cookie } });
    return { status: r.status, text: Buffer.from(await r.arrayBuffer()).toString('utf8') };
  };
  const post = (url, body, cookie = '') => fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, cookie }, body: JSON.stringify(body) });
  const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const signIn = async (who) => {
    let r = await post('/api/auth/login', who);
    assert.equal(r.status, 200, `${who.identifier} signs in`);
    let cookie = cookieOf(r);
    if ((await r.json()).demoPass) {
      r = await post('/api/auth/2fa/demo-pass', {}, cookie);
      cookie = cookieOf(r);
    }
    return async (url) => {
      const got = await get(url, cookie);
      assert.equal(got.status, 200, `${url} for ${who.identifier}: ${got.text.slice(0, 200)}`);
      return JSON.parse(got.text);
    };
  };
  const tryAs = async (who, body) => {
    const first = await post(`/api/auth/demo/${who}`, body);
    const said = await first.json();
    const passed = said.demoPass ? await (await post('/api/auth/2fa/demo-pass', {}, cookieOf(first))).json() : said;
    assert.ok(passed.user, `${who}: ${JSON.stringify(passed)}`);
    return passed.user.studentId;
  };
  return { get, post, signIn, tryAs, stop, log: () => log };
}

function rowCounts(value, prefix = '') {
  const out = {};
  for (const [key, v] of Object.entries(value || {})) {
    if (Array.isArray(v)) out[`${prefix}${key}`] = v.length;
    else if (v && typeof v === 'object' && !prefix) Object.assign(out, rowCounts(v, `${key}.`));
  }
  return out;
}

function filesUnder(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(full));
    else out.push(full);
  }
  return out;
}

const siteShape = (dir) => filesUnder(dir).filter((f) => !f.endsWith('views.json')).sort().map((f) => `${path.relative(dir, f)} ${crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')}`);
const overlap = (a, b) => a.day === b.day && a.start < b.end && b.start < a.end;

async function demoRichChecks({ check, root }) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-demo-rich-'));
  const demoPrivate = path.join(data, 'private', 'demo');
  const siteDir = path.join(demoPrivate, 'site');
  const dbFile = path.join(data, 'db', 'demo', 'db.json');
  const read = () => JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  let server = null;
  const running = async () => {
    if (!server) server = await startDemo(root, data);
    return server;
  };
  try {
    await check('demo rich data: the sample university is prepared with people, classes, requests, money and activity in useful amounts, the website and people first', async () => {
      const { demoScripts } = require('../../server/lib/demo-reset');
      const names = demoScripts(root).map((f) => path.basename(f));
      assert.deepEqual(names.slice(0, 3), hasShowSite(root) ? ['demo-website.js', 'demo-people.js', 'demo-academics.js'] : ['demo-people.js', 'demo-academics.js', 'demo-grades.js']);
      assert.deepEqual(names.slice(-2), ['demo-quality.js', 'demo-dashboard.js']);
      await running();
      const db = read();
      const roles = db.users.reduce((n, u) => ({ ...n, [u.role]: (n[u.role] || 0) + 1 }), {});
      assert.ok(roles.student >= 40 && roles.teacher >= 10 && roles.staff >= 3, JSON.stringify(roles));
      assert.ok(db.users.every((u) => u.active !== false && u.orgUnitId && (u.roles || []).length), 'every account has a unit and a role');
      assert.ok(db.academics.courses.length >= 10 && db.academics.courses.every((c) => c.credits > 0), 'courses with credits');
      const statuses = new Set(db.requests.map((r) => r.status));
      for (const s of ['submitted', 'processing', 'approved', 'attention', 'rejected', 'cancelled']) assert.ok(statuses.has(s), `a ${s} request`);
      assert.ok(db.requests.length >= 30 && new Set(db.requests.map((r) => r.userId)).size >= 20, 'requests of many students');
      const counts = rowCounts(db);
      const least = { grades: 150, attendanceMarks: 500, submissions: 100, feeInvoices: 30, feeReceipts: 15, activitySignUps: 20, scholarshipApplications: 6, internships: 3, bookings: 6, issues: 8, advisorAppointments: 8, announcements: 8 };
      for (const [key, n] of Object.entries(least)) assert.ok(counts[key] >= n, `${key}: ${counts[key]} of at least ${n}`);
      const owed = db.feeInvoices.map((i) => i.totalSatang - db.feePayments.filter((p) => p.invoiceId === i.id && p.status === 'confirmed').reduce((s, p) => s + p.amountSatang, 0));
      assert.ok(owed.some((v) => v === 0) && owed.some((v, i) => v > 0 && v < db.feeInvoices[i].totalSatang) && owed.some((v, i) => v === db.feeInvoices[i].totalSatang), 'paid, partly paid and unpaid fees');
      assert.ok(owed.every((v) => v >= 0));
      assert.ok(db.scholarshipCalls.every((c) => c.status === 'open'), 'students can apply');
    });

    await check('demo rich data: the sample student has no two classes at once and sees this term, every class has a teacher and 12 to 35 students, and the sample teacher sees their classes and a signing queue', async () => {
      const s = await running();
      const student = await s.signIn(STUDENT);
      const mine = await student('/api/me/class-timetable');
      assert.equal(mine.termId, '2569-2', 'the term in progress');
      assert.ok(mine.sections.length >= 5, `${mine.sections.length} classes`);
      const db = read();
      const me = db.users.find((u) => u.studentId === STUDENT.identifier);
      const meetings = db.academics.enrollments.filter((e) => e.userId === me.id && e.termId === '2569-2')
        .flatMap((e) => db.academics.sections.find((x) => x.id === e.sectionId).schedule.map((m) => ({ ...m, section: e.sectionId })));
      const clashes = meetings.flatMap((a, i) => meetings.slice(i + 1).filter((b) => overlap(a, b)).map((b) => `${a.section} and ${b.section}`));
      assert.deepEqual(clashes, []);
      for (const section of db.academics.sections.filter((x) => x.termId === '2569-2')) {
        const n = db.academics.enrollments.filter((e) => e.sectionId === section.id).length;
        assert.ok(n >= 12 && n <= 35 && n <= section.seats, `${section.id}: ${n} of ${section.seats}`);
        assert.ok(section.teacherIds.length, `${section.id} has a teacher`);
      }
      const teacher = await s.signIn(TEACHER);
      assert.ok((await teacher('/api/assignments/teaching')).items.length >= 6, 'every class of the sample teacher');
      assert.ok((await teacher('/api/teacher/requests')).requests.length >= 3, 'requests waiting for a signature');
      assert.ok((await student('/api/scholarships/me')).total >= 1);
    });

    await check('demo rich data: the made people have the published password of their position on a demo site, the try buttons draw different ones of them, each with work of their own', async () => {
      const s = await running();
      const { verifyPassword } = require('../../server/lib/password');
      const seeded = new Set(JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'seed.json'), 'utf8')).users.map((u) => u.studentId));
      const made = read().users.filter((u) => !seeded.has(u.studentId));
      assert.ok(made.length >= 45);
      assert.equal(new Set(made.map((u) => u.passwordHash)).size, made.length, 'no two share a password');
      const { samplePasswordOf } = require('../../server/lib/demo-accounts');
      const opened = await Promise.all(made.map((u) => verifyPassword(samplePasswordOf(u), u.passwordHash)));
      assert.ok(opened.every((ok) => ok === true));
      const db = read();
      for (const [who, least] of [['student', 3], ['teacher', 3], ['approver', 2]]) {
        const drawn = new Set();
        for (let i = 0; i < 9; i += 1) {
          drawn.add(await s.tryAs(who, { random: true }));
        }
        assert.ok(drawn.size >= least, `${who}: ${[...drawn].join(' ')}`);
      }
      assert.equal(await s.tryAs('student', {}), STUDENT.identifier, 'the lead account without asking for a random one');
      assert.equal((await s.post('/api/auth/demo/any', {})).status, 200);
      for (const u of db.users.filter((x) => x.role === 'student')) assert.ok(db.academics.enrollments.filter((e) => e.userId === u.id).length >= 3, `${u.studentId} has classes`);
      for (const u of db.users.filter((x) => x.role === 'teacher')) assert.ok(db.academics.sections.some((x) => (x.teacherIds || []).includes(u.id)), `${u.studentId} teaches a class`);
      for (const n of [1, 2, 3, 4, 5]) assert.ok(db.users.some((u) => u.studentId === `approver-00${n}` && u.roles.length), `approver ${n}`);
    });

    await check('demo rich data: every teacher of a built demo is one of its shared accounts, so none of them is asked to set up two steps', async () => {
      const s = await running();
      const shared = new Set(JSON.parse(fs.readFileSync(path.join(demoPrivate, 'snapshot', 'manifest.json'), 'utf8')).accounts);
      const teachers = read().users.filter((u) => u.role === 'teacher' || (u.roles || []).some((r) => r.roleId === 'teacher'));
      assert.ok(teachers.length >= 10, `${teachers.length} teachers`);
      assert.deepEqual(teachers.filter((u) => !shared.has(u.id)).map((u) => u.studentId), []);
      const me = await (await s.signIn(TEACHER))('/api/me');
      assert.deepEqual([me.twoFactorRequired, me.needsTwoFactorSetup], [false, false]);
    });

    await check('demo rich data: outside a demo site the made people get no password anyone knows', () => {
      const source = fs.readFileSync(path.join(root, 'scripts', 'demo-people.js'), 'utf8');
      assert.match(source, /const demo = lockedMode\(\) === 'demo';/);
      assert.match(source, /passwordHash: demo \? await hashPassword\(samplePasswordOf\(a\)\) : unusable\(\)/);
    });

    await showCheck(root, check)('demo rich data: the public website lists ten posts, opens a post and every faculty and unit page with their pictures, in Thai and English', async () => {
      const s = await running();
      const fixture = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'site', 'site.json'), 'utf8'));
      const units = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'site', 'units.json'), 'utf8')).units;
      const { createSitePages } = require('../../server/lib/site-pages');
      const { createFacultySites } = require('../../server/lib/faculty-sites');
      const posts = createSitePages(siteDir, { renumber: false }).list({ publishedOnly: true }).filter((p) => p.slug !== 'index');
      const weeks = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'timeline', 'weeks.json'), 'utf8')).filter((w) => Date.parse(w.from) + 7 * 864e5 <= Date.now());
      assert.ok(posts.length >= fixture.posts.length + (weeks.length - 1) * 2, `${posts.length} posts`);
      for (const p of posts) {
        for (const lang of ['th', 'en']) assert.ok(p.title[lang] && p.summary[lang] && p.blocks.every((b) => !b.body || b.body[lang].length), `post ${p.slug} in ${lang}`);
        assert.ok(p.cover, `post ${p.slug} has a picture`);
        assert.doesNotMatch(JSON.stringify(p), /\{(sat:|sun:)?[+-]\d+\}/);
      }
      assert.ok(posts.some((p) => Date.now() - Date.parse(p.createdAt) < 14 * 864e5) || !weeks.length, 'recent');
      const sites = createFacultySites(siteDir).list();
      assert.equal(sites.length, units.length);
      for (const site of sites) {
        for (const lang of ['th', 'en']) assert.ok(site.faculty[lang] && site.intro[lang] && site.pages.every((p) => p.title[lang]), `${site.code} in ${lang}`);
        const rich = fs.existsSync(path.join(root, 'scripts', 'fixtures', 'site', 'faculties', `${site.code}.json`));
        const least = site.kind === 'faculty' ? 8 : 6;
        assert.ok(site.cover && (rich ? site.pages.length >= least && site.pages.length <= 12 && site.look : site.pages.length === 4), `${site.code}: ${site.pages.length} pages`);
        const all = [site, ...site.pages].flatMap((p) => p.blocks);
        for (const b of all) for (const x of [...(b.people || []), ...(b.cards || []), ...(b.type === 'quote' ? [b] : [])]) assert.ok(!rich || x.image, `${site.code}: no picture for ${JSON.stringify(x.name || x.title)}`);
        if (site.kind === 'faculty') assert.ok(all.some((b) => b.type === 'video' && b.video && b.image), `${site.code} has a clip`);
        assert.ok([site.blocks, ...site.pages.map((p) => p.blocks)].every((blocks) => blocks.length), `${site.code} has no empty page`);
        assert.doesNotMatch(JSON.stringify(site), /\{(\w+:)?[+-]?\w+\}/, `${site.code}: every date and name is filled in`);
        assert.ok(read().orgUnits.some((u) => u.siteCode === site.code), `${site.code} is a unit of the organisation`);
      }
      const names = read().orgUnits.map((u) => u.name.th);
      assert.equal(new Set(names).size, names.length, 'no unit twice');
      const pictures = new Set();
      const open = async (url) => {
        const got = await s.get(url);
        assert.equal(got.status, 200, url);
        assert.doesNotMatch(got.text, /\{(\w+:)?[+-]?\w+\}/, `${url}: every date and name is filled in`);
        for (const m of got.text.matchAll(/\/media\/[\w/-]+\.(?:webp|webm|pdf)/g)) pictures.add(m[0]);
        return got.text;
      };
      const newest = posts.find((p) => p.attachments.length);
      for (const lang of ['th', 'en']) {
        const home = await open(`/edu/?lang=${lang}`);
        for (const p of posts.slice(0, 3)) assert.ok(home.includes(`/edu/${p.slug}`), `the home page lists post ${p.slug}`);
        for (const [, href] of home.matchAll(/<a class="(?:st-slide__in|bk-card__link)" href="([^"]+)"/g)) await open(`${href}?lang=${lang}`);
        assert.ok((home.match(/class="bk-card__link"/g) || []).length === 9 && home.includes(lang === 'th' ? 'ภาพในเว็บนี้สร้างด้วย AI' : 'made with AI'), 'the home page leads to the nine faculties and says that its pictures were made with AI');
        assert.ok((await open(`/edu/${newest.slug}?lang=${lang}`)).includes(newest.attachments[0].file));
        for (const site of sites) {
          await open(`/edu/${site.code}/?lang=${lang}`);
          if (site.look) for (const p of site.pages) await open(`/edu/${site.code}/${p.id}?lang=${lang}`);
        }
        await open(`/units?lang=${lang}`);
      }
      assert.ok(pictures.size >= 30, `${pictures.size} pictures`);
      for (const url of pictures) assert.equal((await s.get(url)).status, 200, url);
    });

    await check('demo rich data: no sample text names the maker, uses a real e-mail domain or links Facebook, and the prepared data stays small', async () => {
      await running();
      const db = read();
      const settings = JSON.parse(fs.readFileSync(path.join(demoPrivate, 'settings.json'), 'utf8'));
      const own = Object.fromEntries(Object.entries(db).filter(([key]) => !/legal|privacy/i.test(key)));
      const fixtures = path.join(root, 'scripts', 'fixtures', 'site');
      const texts = [JSON.stringify(own), JSON.stringify(settings.sitePages || {}), ...filesUnder(siteDir).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(f, 'utf8')),
        ...(hasShowSite(root) ? filesUnder(fixtures) : []).filter((f) => f.endsWith('.json') && path.relative(fixtures, f) !== 'legal.json').map((f) => fs.readFileSync(f, 'utf8'))];
      for (const text of texts) {
        assert.doesNotMatch(text.replace(/ArkadianHaus/g, ''), /arkadian|อาร์คคาเดียน/i);
        assert.doesNotMatch(text, /(facebook|fb)\.com|google\.com\/maps/i);
        const foreign = (text.match(/[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+/gi) || []).filter((e) => !/[@.]example\.(edu|com|org|net)$/i.test(e));
        assert.deepEqual(foreign, []);
      }
      assert.ok(fs.statSync(dbFile).size < 6 * 1024 * 1024, 'the database stays under 6 MB');
      assert.ok(filesUnder(siteDir).reduce((n, f) => n + fs.statSync(f).size, 0) < 72 * 1024 * 1024, 'the website stays under 72 MB');
    });

    await check('demo rich data: every demo script can run again and adds nothing', async () => {
      await running();
      await server.stop();
      server = null;
      const { childEnv, demoScripts, SCRIPT_ARGS } = require('../../server/lib/demo-reset');
      const config = { root, database: { adapter: 'json', json: { file: path.join(data, 'db', 'db.json') } } };
      const restore = setEnv({ SCX_PRIVATE_DIR: path.join(data, 'private') });
      let env = null;
      try {
        env = childEnv(config);
      } finally {
        restore();
      }
      const before = rowCounts(read());
      const site = siteShape(siteDir);
      for (const file of demoScripts(root)) {
        const r = spawnSync(process.execPath, [file, ...(SCRIPT_ARGS[path.basename(file)] || [])], { cwd: root, env, encoding: 'utf8', timeout: 120000 });
        assert.equal(r.status, 0, `${path.basename(file)}: ${r.stdout}${r.stderr}`);
      }
      assert.deepEqual(rowCounts(read()), before);
      assert.deepEqual(siteShape(siteDir), site);
    });
  } finally {
    if (server) await server.stop();
    fs.rmSync(data, { recursive: true, force: true });
  }
}

module.exports = { demoRichChecks };
