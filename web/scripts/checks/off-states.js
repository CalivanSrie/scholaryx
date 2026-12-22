'use strict';

/**
 * A system that is off or not set up shows nothing of itself (no button, link, menu item, hint or page), and
 * shows everything again once it is on. On a server of its own that starts the way an installation can be
 * left: no class timetable, no advisor, email set up, and the university sign-in switched on in its
 * settings but pointing at a provider that is not running.
 *   - email off / on: the inbox's "email the answer" and the contact settings' hint follow it
 *   - university pages off (Admin → Systems): no site management for anyone, robots.txt without their pages
 *   - front page, its news and the university pages on or off in every combination: no link on any public
 *     page leads to a page that is not there
 *   - no timetable: no "ask a teacher to sign", no "teaching" for teachers; both back once one is imported
 *   - "forgot password" has no "off" screen of its own (the server sends it to sign-in)
 *   - the university sign-in: its button only while the provider answers; switched on only after it answers
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { startMockOidc } = require('../lib/mock-oidc');

const SECRET = 'off-states-secret';

async function offStateChecks({ check, root, call: mainCall, signIn: mainSignIn }) {
  // ---------- On the main test server: email is not set up there ----------

  await check('email off: the inbox offers no "email the answer" and no hint about email', async () => {
    await mainSignIn('admin', 'scholaryx-admin');
    assert.equal((await mainCall('GET', '/api/site/messages')).data.mail, false);
    const page = (await mainCall('GET', '/site')).data;
    assert.match(page, /<label class="switch switch--row" id="mb-notify-row" hidden>/, 'the switch starts hidden');
    assert.doesNotMatch(page, /mb-notify-why|data-i18n="contactSettings\.intro"/, 'no "email is not set up" line, no fixed hint');
    const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
    for (const key of ['inbox.notifyOff', 'inbox.noEmail']) assert.ok(!(key in en), `${key} is gone`);
    assert.doesNotMatch(en['contactSettings.introNoMail'], /email\./i, 'the hint without email says nothing of sending');
  });

  // ---------- A server of its own ----------

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-off-'));
  const dbFile = path.join(tmp, 'db.json');
  const privateDir = path.join(tmp, 'private');
  // The demo data without its timetable and without the student's advisor: nobody to ask for a signature.
  const createJson = require('../../server/db/adapters/json');
  await createJson({ file: dbFile, seed: require('../lib/fixtures').SAMPLE_SEED }, { root });
  const data = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  data.timetable = { terms: {} };
  data.users.forEach((u) => { delete u.advisorId; });
  fs.writeFileSync(dbFile, JSON.stringify(data));
  // The university sign-in left on, pointing at a provider that is not running (the demo one, stopped).
  const deadPort = await testPort();
  const dead = `http://127.0.0.1:${deadPort}`;
  fs.mkdirSync(privateDir, { recursive: true });
  fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({
    auth: { sso: { enabled: true, provider: 'other', issuer: dead, clientId: 'demo-client', scopes: 'openid email profile', matchBy: 'email' } },
  }));

  const port = await testPort();
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1',
      SCX_JSON_FILE: dbFile, SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
      SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '',
      SCX_SSO_CLIENT_SECRET: SECRET,
      // Email set up; nothing is sent here (no message or password reset is asked for).
      SCX_SMTP_URL: 'smtp://mailer:secret@127.0.0.1:9', SCX_MAIL_FROM: 'no-reply@example.ac.th',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=')) cookie = line.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  };
  const upload = async (url, text) => {
    const proof = await call('POST', '/api/proof/token', { purpose: 'timetable_import', password: 'scholaryx-admin' });
    return (await fetch(base + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'list.csv', 'X-Scholaryx-Proof-Token': (proof.data && proof.data.token) || '', Cookie: cookie },
      body: Buffer.from(text, 'utf8'),
    })).json();
  };
  const as = async (identifier, password) => {
    cookie = '';
    const r = await call('POST', '/api/auth/login', { identifier, password });
    assert.equal(r.status, 200, `${identifier} signs in`);
  };
  const asAdmin = () => as('admin', 'scholaryx-admin');
  const asStaff = () => as('staff-001', 'scholaryx-staff');
  const asStudent = () => as('64000001', 'scholaryx-demo');
  const asTeacher = () => as('teacher-003', 'scholaryx-teacher3');

  /** Systems switched in Admin → Systems; the university pages and the front page as wanted, everything else as it is. */
  const setFeatures = async (changes) => {
    await asAdmin();
    const r = await call('POST', '/api/admin/features', { changes, password: 'scholaryx-admin' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  const setSite = (enabled) => setFeatures({ website: enabled });
  const setLanding = async (enabled, news) => {
    await setFeatures({ landing: true });
    const now = (await call('GET', '/api/admin/landing')).data;
    const r = await call('POST', '/api/admin/landing', { ...now, news: { enabled: news } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    if (!enabled) await setFeatures({ landing: false });
  };

  try {
    await waitForServer(server, port, () => log);

    // ---------- University sign-in ----------

    await check('sso: switched on in the settings but its provider does not answer: no button', async () => {
      cookie = '';
      assert.equal((await call('GET', '/api/branding')).data.auth.sso, false);
      await asAdmin();
      assert.equal((await call('GET', '/api/admin/settings')).data.status.ssoReady, true, 'the settings themselves are complete');
      const sso = (await call('GET', '/api/admin/features')).data.features.find((f) => f.key === 'sso');
      assert.equal(sso.switch, true, 'the old switch in the settings file was moved to Systems');
      const saved = JSON.parse(fs.readFileSync(path.join(privateDir, 'settings.json'), 'utf8'));
      assert.equal(saved.features.sso, true);
      cookie = '';
      assert.ok(!(await call('GET', '/api/branding')).data.features.includes('sso'), 'not listed while its provider is down');
    });

    const idp = await startMockOidc({ clientSecret: SECRET });
    let idpUp = true;
    const stopIdp = () => {
      if (idpUp) idp.close();
      idpUp = false;
    };
    try {
      const ssoForm = (sso) => ({
        site: { publicUrl: '' },
        auth: {
          passkey: { enabled: false, rpId: '', origins: [] },
          sso: { enabled: true, provider: 'other', tenantId: '', issuer: idp.issuer, clientId: idp.clientId, scopes: 'openid email profile', matchBy: 'email', studentIdClaim: '', allowedDomains: [], ...sso },
        },
        server: { allowedOrigins: [] },
      });
      const save = async (settings) => {
        await asAdmin();
        return call('POST', '/api/admin/settings', { settings, ssoClientSecret: '', password: 'scholaryx-admin' });
      };

      await check('sso: other settings save while it stays on, unchanged, even with its provider down', async () => {
        const r = await save(ssoForm({ issuer: dead, clientId: 'demo-client' }));
        assert.equal(r.status, 200, JSON.stringify(r.data));
      });

      await check('sso: it cannot be switched on in Systems while its provider does not answer', async () => {
        await setFeatures({ sso: false });
        cookie = '';
        assert.equal((await call('GET', '/api/auth/sso')).status, 404);
        await asAdmin();
        const r = await call('POST', '/api/admin/features', { changes: { sso: true }, password: 'scholaryx-admin' });
        assert.equal(r.status, 400);
        assert.equal(r.data.error, 'sso_unreachable');
        assert.ok(r.data.detail, 'says what the connection test found');
        const now = (await call('GET', '/api/admin/features')).data.features.find((f) => f.key === 'sso');
        assert.equal(now.switch, false, 'nothing was saved');
        cookie = '';
        assert.equal((await call('GET', '/api/branding')).data.auth.sso, false);
      });

      await check('sso: switched on once its provider answers, and the button shows; it cannot be moved to a provider that does not answer', async () => {
        assert.equal((await save(ssoForm({}))).status, 200, 'saved while off: nothing is tested');
        await setFeatures({ sso: true });
        await asAdmin();
        assert.equal((await call('GET', '/api/admin/settings')).data.status.ssoReady, true);
        cookie = '';
        const branding = (await call('GET', '/api/branding')).data;
        assert.equal(branding.auth.sso, true);
        assert.ok(branding.features.includes('sso'));
        const start = await call('GET', '/api/auth/sso');
        assert.ok(start.headers.get('location').startsWith(`${idp.issuer}/authorize`));
        const moved = await save(ssoForm({ issuer: dead }));
        assert.equal(moved.status, 400);
        assert.equal(moved.data.fields['auth.sso.enabled'], 'sso_unreachable');
        assert.equal((await call('GET', '/api/admin/settings')).data.settings.auth.sso.issuer, idp.issuer, 'nothing was saved');
      });

      await check('sso: a provider that stops answering takes the button away', async () => {
        stopIdp();
        // Saving anything asks the provider again (otherwise it is asked again after a few minutes).
        assert.equal((await save(ssoForm({ studentIdClaim: 'student_id' }))).status, 200, 'unchanged provider: not tested on save');
        cookie = '';
        assert.equal((await call('GET', '/api/branding')).data.auth.sso, false);
      });
    } finally {
      stopIdp();
    }

    // ---------- Email on ----------

    await check('email on: the inbox knows, so it can offer "email the answer" for a message with an address', async () => {
      await asAdmin();
      assert.equal((await call('GET', '/api/site/messages')).data.mail, true);
    });

    // ---------- University pages off ----------

    await check('university pages off: site management is gone for everyone, with its permissions; robots.txt leaves them out', async () => {
      await setSite(false);
      await asStaff();
      const me = (await call('GET', '/api/me')).data;
      assert.equal(me.siteOn, false);
      assert.ok(!me.permissions.includes('faculty.site') && !me.permissions.includes('site.edit'), 'no permission of a system that is off');
      assert.equal((await call('GET', '/site')).status, 404);
      await asAdmin();
      assert.equal((await call('GET', '/site')).status, 404);
      assert.equal((await call('GET', '/api/site')).status, 404);
      assert.equal((await call('GET', '/api/me')).data.siteOn, false);
      const robots = (await call('GET', '/robots.txt')).data;
      for (const p of ['/edu/', '/units', '/contact', '/qa', '/feedback']) assert.ok(!robots.includes(`Allow: ${p}\n`), `${p} is not listed`);
      assert.match(robots, /^Allow: \/news$/m, 'the front page has its news');
      assert.match(robots, /^Allow: \/programs$/m);
      await setLanding(true, false);
      assert.doesNotMatch((await call('GET', '/robots.txt')).data, /^Allow: \/news$/m, 'news off too: not listed');
      await setLanding(false, false);
      assert.doesNotMatch((await call('GET', '/robots.txt')).data, /^Allow: \/(news|programs)$/m);
      assert.doesNotMatch((await call('GET', '/sitemap.xml')).data, /\/(news|programs)</);
    });

    await check('university pages on: site management and its permission are back for staff, robots.txt lists every page', async () => {
      await setSite(true);
      await setLanding(true, true);
      await asStaff();
      const me = (await call('GET', '/api/me')).data;
      assert.equal(me.siteOn, true);
      assert.ok(me.permissions.includes('faculty.site'), 'the role kept its permission');
      assert.equal((await call('GET', '/site')).status, 200);
      const robots = (await call('GET', '/robots.txt')).data;
      for (const p of ['/edu/', '/news', '/programs', '/units', '/contact', '/qa', '/feedback']) assert.match(robots, new RegExp(`^Allow: ${p}$`, 'm'), p);
    });

    // ---------- Every combination: no link to a page that is not there ----------

    await check('public pages: in every combination of front page, its news and university pages, no link leads to a missing page', async () => {
      await asAdmin();
      // Menus, highlighted button and footer that lead to every public page, as a university would set them.
      const site = (await call('GET', '/api/site')).data.settings;
      const link = (th, en, url) => ({ name: { th, en }, url, children: [] });
      const saved = await call('POST', '/api/site/settings', {
        ...site,
        cta: { label: { th: 'คณะ', en: 'Faculties' }, url: '/programs' },
        menu: [link('ข่าว', 'News', '/news'), link('คณะและหน่วยงาน', 'Faculties & units', '/programs'), link('หน่วยงาน', 'Units', '/units'),
          link('ติดต่อ', 'Contact', '/contact'), link('ถาม-ตอบ', 'Q&A', '/qa'), link('ข้อเสนอแนะ', 'Feedback', '/feedback')],
        footer: { ...site.footer, links: [link('คณะ', 'Faculties', '/programs'), link('ข่าว', 'News', '/news')] },
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
      const landing = (await call('GET', '/api/admin/landing')).data;
      const button = (key, url) => ({ ...landing.buttons[key], enabled: true, url, title: { th: key, en: key } });
      const front = await call('POST', '/api/admin/landing', { ...landing, hero: { ...landing.hero, link: '/edu/' }, buttons: { news: button('news', '/news'), programs: button('programs', '/programs') } });
      assert.equal(front.status, 200, JSON.stringify(front.data));

      const problems = [];
      for (const landingOn of [true, false]) {
        for (const newsOn of [true, false]) {
          for (const siteOn of [true, false]) {
            await setLanding(landingOn, newsOn);
            await setSite(siteOn);
            cookie = '';
            const at = `front ${landingOn ? 'on' : 'off'}, news ${newsOn ? 'on' : 'off'}, site ${siteOn ? 'on' : 'off'}`;
            const expect = {
              '/': landingOn ? 200 : 302,
              '/news': siteOn || (landingOn && newsOn) ? 200 : 404,
              '/programs': siteOn || landingOn ? 200 : 404,
              '/units': siteOn ? 200 : 404,
              '/contact': siteOn ? 200 : 404,
              '/edu/': siteOn ? 200 : 404,
            };
            const links = new Set();
            for (const [page, status] of Object.entries(expect)) {
              const r = await call('GET', page);
              if (r.status !== status) problems.push(`${at}: ${page} answered ${r.status}, not ${status}`);
              if (r.status !== 200) continue;
              for (const m of r.data.matchAll(/href="(\/(?!\/)[^"#]*)/g)) links.add(m[1].replace(/&amp;/g, '&'));
            }
            if (landingOn) {
              const home = (await call('GET', '/')).data;
              if (/href="\/news"/.test(home) !== (expect['/news'] === 200)) problems.push(`${at}: the front page's news button does not follow /news`);
            }
            for (const href of links) {
              const r = await call('GET', href);
              if (r.status === 404) problems.push(`${at}: a link to ${href} is not found`);
            }
          }
        }
      }
      assert.deepEqual(problems, []);
      await setLanding(true, true);
      await setSite(true);
    });

    // ---------- Class timetable ----------

    await check('timetable: none imported and no advisor: nobody to ask, nothing taught, nothing to show', async () => {
      await asStudent();
      const me = (await call('GET', '/api/me')).data;
      assert.equal(me.canAskTeacher, false);
      assert.equal(me.teaches, undefined, 'only teachers are told what they teach');
      assert.equal((await call('GET', '/api/me/timetable')).data.available, false);
      const home = (await call('GET', '/home')).data;
      assert.match(home, /<a class="quick-tile" href="\/status\?filter=submitted" id="go-sign" hidden>/, '"ask a teacher to sign" starts hidden');
      await asTeacher();
      const teacher = (await call('GET', '/api/me')).data;
      assert.equal(teacher.teaches, false);
      assert.equal((await call('GET', '/api/me/timetable')).data.available, false);
      const page = (await call('GET', '/teacher')).data;
      assert.match(page, /<a class="quick-tile" href="#teaching" id="go-teaching" hidden>/);
      assert.match(page, /<section id="teaching" data-i18n-label="teacher\.teaching" hidden aria-label="Teaching timetable">/);
      assert.doesNotMatch(page, /teacher\.noTeaching/, 'no "no timetable yet" line');
      await asStaff();
      assert.equal((await call('GET', '/api/me')).data.teaches, undefined);
    });

    await check('timetable: once imported, the student can ask a teacher of a class and the teacher sees what they teach', async () => {
      await asAdmin();
      const sections = await upload('/api/admin/timetable/import/sections?term=2570%2F1', [
        'course_code,course_name,faculty,section,teacher_ids,day,start,end,room',
        'CPE101,การเขียนโปรแกรม,คณะวิศวกรรมศาสตร์,001,teacher-003,จ,09:00,12:00,EN-301',
      ].join('\n'));
      assert.ok(sections.ok, JSON.stringify(sections));
      const enrol = await upload('/api/admin/timetable/import/enrollments?term=2570%2F1', 'student_id,course_code,section\n64000001,CPE101,001\n');
      assert.ok(enrol.ok, JSON.stringify(enrol));
      await asStudent();
      assert.equal((await call('GET', '/api/me')).data.canAskTeacher, true);
      const mine = (await call('GET', '/api/me/timetable')).data;
      assert.equal(mine.available, true);
      assert.deepEqual(mine.classes.map((c) => c.code), ['CPE101']);
      assert.equal((await call('GET', '/api/me/signer-options')).data.courses[0].teachers[0].name.length > 0, true);
      await asTeacher();
      assert.equal((await call('GET', '/api/me')).data.teaches, true);
      assert.equal((await call('GET', '/api/me/timetable')).data.available, true);
    });

    await check('admissions off: the enrol page, its routes and the session part its menu entry needs are gone for everyone', async () => {
      for (const who of [asAdmin, asStaff]) {
        await who();
        assert.equal((await call('GET', '/admissions-office')).status, 404);
        for (const url of ['/api/admissions/enrol/rounds', '/api/admissions/rounds/ar_00000000-0000-4000-8000-000000000000/enrol', '/api/admissions/rounds/ar_00000000-0000-4000-8000-000000000000/summary',
          '/api/admissions/rounds/ar_00000000-0000-4000-8000-000000000000/export.xlsx?kind=applicants']) assert.equal((await call('GET', url)).status, 404, url);
        assert.equal((await call('POST', '/api/admissions/rounds/ar_00000000-0000-4000-8000-000000000000/enrol', { applicationIds: [], idemKey: 'off-state-check-0001' })).status, 404);
        assert.equal((await call('GET', '/api/me')).data.admissionsEnrol, undefined);
      }
      cookie = '';
      assert.equal((await call('GET', '/api/admissions/enrol/rounds')).status, 404, 'signed out too');
    });

    // ---------- Pages a server switch already leads away from ----------

    await check('"forgot password" has no "off" screen (the server sends it to sign-in); sign-up has no page at all', async () => {
      const forgot = fs.readFileSync(path.join(root, 'views', 'forgot.html'), 'utf8');
      assert.doesNotMatch(forgot, /forgot-off|forgot\.off/);
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      assert.ok(!('forgot.off' in th));
      cookie = '';
      assert.equal((await call('GET', '/signup')).status, 404, 'sign-up is gone, not switched off');
    });
  } finally {
    server.kill();
    if (problemsIn(log)) console.log(`[off-states server]\n${log}`);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Server output worth showing: an unexpected error (the provider warnings are expected here). */
const problemsIn = (log) => /\[server\] unexpected error|\[unhandled\]/.test(log);

module.exports = { offStateChecks };
