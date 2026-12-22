'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { startAdmissionsServer, ADMIN, STUDENT } = require('./admissions-fixture');
const { SAMPLE_SEED } = require('../lib/fixtures');

const STAFF = { identifier: 'staff-001', password: 'scholaryx-staff' };
const STUDENT_PAGES = ['/grades', '/registration', '/advisor', '/fees', '/scholarships'];
const HTML = { Accept: 'text/html' };
const DAY = 24 * 3600e3;

const read = (root, ...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const words = (root, lang) => JSON.parse(read(root, 'public', 'i18n', `${lang}.json`));

async function seed(tmp, root) {
  fs.mkdirSync(path.join(tmp, 'admissions'), { recursive: true });
  const dbFile = path.join(tmp, 'db.json');
  const db = await require(path.join(root, 'server', 'db', 'adapters', 'json'))({ file: dbFile, seed: SAMPLE_SEED }, { root });
  const now = new Date().toISOString();
  const made = await db.savePrivacyNotice({
    id: `pn_${crypto.randomUUID()}`, audience: 'everyone', status: 'draft', title: { en: 'Privacy', th: 'ความเป็นส่วนตัว' },
    blocks: [{ kind: 'paragraph', text: { en: 'x', th: 'x' } }], number: null, publishedAt: null, publishedBy: null, createdBy: 'u', createdAt: now, updatedAt: now,
  }, { expectedVersion: 0 });
  await db.publishPrivacyNotice({ id: made.id, expectedVersion: made.version, by: 'u', at: now });
  if (typeof db.close === 'function') await db.close();
  const admissionsFile = path.join(tmp, 'admissions', 'admissions.json');
  const { ConflictError } = require(path.join(root, 'server', 'db'));
  const adb = await require(path.join(root, 'server', 'db', 'admissions', 'admissions-json'))({ file: admissionsFile }, { ConflictError });
  const code = `D${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  await adb.saveRound({ code, name: { en: `Round ${code}`, th: `รอบ ${code}` }, kind: 'portfolio', status: 'open', opensAt: new Date(Date.now() - DAY).toISOString(), closesAt: new Date(Date.now() + 30 * DAY).toISOString(), createdBy: 'staff-x' });
  await adb.close();
  return { dbFile, admissionsFile };
}

const locs = (xml) => new Set([...String(xml).matchAll(/<loc>https?:\/\/[^/<]+(\/[^<]*)<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&').split('?')[0]));
const allowed = (txt) => new Set([...String(txt).matchAll(/^Allow: (\/\S*)$/gm)].map((m) => m[1]));
const dtText = (html, key) => {
  const m = new RegExp(`<dt data-i18n="${key.replace(/\./g, '\\.')}"[^>]*>([^<]*)</dt>`).exec(html);
  return m ? m[1].trim() : null;
};

async function s13DecisionsChecks({ check, root }) {
  await check('s13 decisions: the privacy notice of the demo names no provider the code does not use, follows PDPA sections 28 and 29 for transfers, and gives a fixed period for e-mails', async () => {
    const fonts = read(root, 'public', 'css', 'base', 'fonts.css');
    assert.ok(!/https?:\/\//.test(fonts), 'the fonts are served by the site itself');
    const { NOTICE } = require(path.join(root, 'scripts', 'lib', 'demo-privacy-notice.js'));
    for (const lang of ['en', 'th']) {
      const all = [NOTICE.title, ...NOTICE.blocks.map((b) => b.text)].map((t) => t[lang]).join('\n');
      assert.ok(!/google/i.test(all), `${lang}: the notice says the site uses Google, but the pages load nothing from Google`);
      assert.ok(!/cloudflare/i.test(all), `${lang}: the notice names a provider as fact`);
      assert.ok(lang === 'en' ? /sections 28 and 29 of the PDPA/.test(all) : /มาตรา 28 และมาตรา 29/.test(all), `${lang}: transfers abroad cite PDPA sections 28 and 29`);
      assert.ok(lang === 'en' ? /no longer than 12 months/.test(all) : /ไม่เกิน 12 เดือน/.test(all), `${lang}: e-mails sent to the contact address have a fixed period`);
    }
  });

  await check('s13 decisions: the integrity page shows a plain "nothing for you" state with no part to show, and its own words when a case, student or section is not found', async () => {
    const src = read(root, 'public', 'js', 'pages', 'integrity.js');
    assert.match(src, /if \(!list\.length\) body\.replaceChildren\(notice\(t\('integrity\.nothing'\)\)\);\s*else if \(state\.tab === 'own'\)/, 'with no tab the page asks no API and says there is nothing for this person');
    assert.equal((src.match(/goneLine\(err, 'integrity\.caseGone'\)/g) || []).length, 3, 'opening a case, sending a statement and proposing an outcome say the case was not found');
    assert.equal((src.match(/goneLine\(err, 'integrity\.reportGone'\)/g) || []).length, 1, 'a report on a student outside the section says so');
    assert.match(src, /const goneLine = \(err, key\) => \(err && err\.status === 404 \? notice\(t\(key\), 'bad'\) : errorLine\(err\)\);/);
    for (const lang of ['en', 'th']) {
      const d = words(root, lang);
      for (const k of ['integrity.nothing', 'integrity.caseGone', 'integrity.reportGone']) assert.ok(d[k] && d[k].trim(), `${lang} ${k}`);
      assert.equal(d['integrity.nothing'], d['graduation.none'], `${lang}: the same words as the other pages with nothing to show`);
    }
  });

  await check('s13 decisions: the sign-in page asks for no privacy notice in the browser: without a published notice it holds no link at all', async () => {
    const login = read(root, 'views', 'login.html');
    assert.ok(!/privacy-notice-link\.js|\/api\/privacy\/notice/.test(login), 'no script on the sign-in page asks for the notice');
    assert.ok(!fs.existsSync(path.join(root, 'public', 'js', 'pages', 'privacy-notice-link.js')), 'the script that asked for it is gone');
    const { withNoticeLink } = require(path.join(root, 'server', 'lib', 'role-pages.js'));
    assert.ok(!/privacy-notice-link/.test(withNoticeLink(login, false)), 'no published notice: no link and no hidden element');
    const shown = withNoticeLink(login, true);
    assert.match(shown, /<p class="auth__forgot" id="privacy-notice-link"><a href="\/privacy-notice" data-i18n="privacy\.public\.link"><\/a><\/p>/);
  });

  let s = null;
  let tmp = null;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13-decisions-'));
    const files = await seed(tmp, root);
    s = await startAdmissionsServer(root, {
      features: { admissions: true, privacy: true, verify: true, website: true, landing: true, grades: true, registration: true, advisors: true, fees: true, scholarships: true, integrity: true },
      env: { SCX_JSON_FILE: files.dbFile, SCX_ADMISSIONS_JSON_FILE: files.admissionsFile },
    });
    const { call, signIn } = s;
    const en = words(root, 'en');
    const th = words(root, 'th');

    await check('s13 decisions: a student-only page answers someone who is not a student with a formal 403 "for students only" page leading to their own start page', async () => {
      await signIn('student', STUDENT);
      await signIn('staff', STAFF);
      await signIn('admin', ADMIN);
      for (const p of STUDENT_PAGES) {
        assert.equal((await call('GET', p, { as: 'student', headers: HTML })).status, 200, `${p} opens for a student`);
        for (const [as, home] of [['staff', '/staff'], ['admin', '/console']]) {
          const r = await call('GET', p, { as, headers: HTML });
          assert.equal(r.status, 403, `${p} as ${as}`);
          assert.match(String(r.headers.get('content-type')), /text\/html/);
          const body = String(r.data);
          assert.ok(body.includes(en['error.code.students_only']) || body.includes(th['error.code.students_only']), `${p} as ${as} says the page is for students`);
          assert.ok(body.includes('students_only'), 'the error line names the reason');
          assert.ok(body.includes(`href="${home}"`), `${p} as ${as} leads to ${home}`);
          const api = await call('GET', p, { as, headers: { Accept: 'application/json' } });
          assert.deepEqual([api.status, api.data && api.data.error], [403, 'students_only']);
        }
      }
      assert.equal((await call('GET', '/grades', { headers: HTML })).status, 302, 'signed out still goes to sign in first');
    });

    await check('s13 decisions: /profile labels the account number "Student number" only for a student', async () => {
      const mine = String((await call('GET', '/profile', { as: 'student', headers: HTML })).data);
      assert.ok(mine.includes('data-i18n="profile.studentId"'));
      assert.ok([en['profile.studentId'], th['profile.studentId']].includes(dtText(mine, 'profile.studentId')));
      for (const as of ['staff', 'admin']) {
        const html = String((await call('GET', '/profile', { as, headers: HTML })).data);
        assert.ok(!html.includes('data-i18n="profile.studentId"'), `${as} is not labelled as a student`);
        assert.ok([en['announcements.col.number'], th['announcements.col.number']].includes(dtText(html, 'announcements.col.number')), `${as} sees "Account number"`);
      }
    });

    await check('s13 decisions: with a notice published, the sign-in page shows its link from the first paint, with no request for it', async () => {
      const html = String((await call('GET', '/login', { headers: HTML })).data);
      assert.match(html, /<p class="auth__forgot" id="privacy-notice-link"><a href="\/privacy-notice"/);
      assert.ok(!/id="privacy-notice-link" hidden/.test(html), 'the link is not hidden');
      assert.ok(!/privacy-notice-link\.js/.test(html));
    });

    await check('s13 decisions: sitemap.xml leaves out every page that asks not to be indexed (/apply); robots.txt still lets crawlers read it', async () => {
      const apply = await call('GET', '/apply', { headers: HTML });
      assert.equal(apply.status, 200);
      assert.match(String(apply.headers.get('x-robots-tag')), /noindex/);
      const xml = locs((await call('GET', '/sitemap.xml')).data);
      assert.ok(xml.has('/privacy-notice') && xml.has('/login'), 'the other pages are still listed');
      assert.ok(!xml.has('/apply'), 'sitemap.xml does not list /apply');
      assert.ok(allowed((await call('GET', '/robots.txt')).data).has('/apply'), 'robots.txt allows /apply so its noindex can be read');
      for (const p of xml) {
        const r = await call('GET', p, { headers: HTML });
        assert.ok(!/noindex/.test(String(r.headers.get('x-robots-tag') || '')), `${p} is listed but asks not to be indexed`);
      }
    });
  } finally {
    if (s) await s.stop();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { s13DecisionsChecks };
