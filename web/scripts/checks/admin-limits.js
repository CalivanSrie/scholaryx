'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');
const { makeWebp } = require('../lib/test-files');
const { listRoutes } = require('./fuzz-routes');
const { sanitizeHtml } = require('../../server/lib/html-sanitize');
const { normalizeBlocks } = require('../../server/lib/blocks');
const { isLinkAllowed } = require('../../server/lib/landing');
const { buildBrandCss, contrastOnWhite } = require('../../server/lib/branding');
const { createAccess } = require('../../server/lib/access');
const { createSettings } = require('../../server/lib/settings');
const guard = require('../../server/lib/admin-guard');

const ADMIN = ['admin', 'scholaryx-admin'];
const TABLE = path.join('scripts', 'fixtures', 'back-office-routes.json');
const BACK_OFFICE = (key) => /^[A-Z]+ \/api\/(admin|staff|site|imports|academics|docgen)\//.test(key) || ['POST /api/workflow/bulk', 'POST /api/workflow/cases/:id/decide'].includes(key);

async function unitChecks({ check, root }) {
  await check('admin limits (A): content HTML keeps no code, frames, styles or unsafe links', async () => {
    const dirty = '<p style="position:fixed" onclick="x()">Hi<script>alert(1)</script><iframe src="https://evil.example"></iframe><object data="x"></object>'
      + '<a href="javascript:alert(1)">a</a><a href="data:text/html,x">b</a><a href="vbscript:x">c</a><a href="&#106;avascript:x">d</a><a href="https://ok.example">e</a><style>body{display:none}</style></p>';
    const clean = sanitizeHtml(dirty);
    assert.doesNotMatch(sanitizeHtml('<embed src="x.swf"><p>after</p>'), /embed|swf/);
    assert.doesNotMatch(clean, /<script|<iframe|<embed|<object|<style|style=|onclick|javascript:|data:|vbscript:/i, clean);
    assert.match(clean, /href="https:\/\/ok\.example"/);
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example/x', ' javascript:x']) assert.equal(isLinkAllowed(bad), false, bad);
    for (const good of ['https://a.example', 'http://a.example/x', '/news']) assert.equal(isLinkAllowed(good), true, good);
    const blocks = normalizeBlocks([{ type: 'html', html: '<script>x</script>' }, { type: 'text', title: '<b>T</b>', body: '<img src=x onerror=1>' }, { type: 'contact', website: 'javascript:x' }]);
    assert.deepEqual(blocks.map((b) => b.type), ['text', 'contact'], 'only the ready-made block types');
    assert.doesNotMatch(JSON.stringify(blocks), /<script|javascript:/);
    const { esc } = require('../../server/lib/landing-page').parts;
    assert.deepEqual([esc(blocks[0].title.en), esc(blocks[0].body.en[0])], ['&lt;b&gt;T&lt;/b&gt;', '&lt;img src=x onerror=1&gt;'], 'typed brackets are words, shown escaped');
  });

  await check('admin limits (A): brand colours are plain hex values from the server file that read on white', async () => {
    const css = buildBrandCss({ colors: { primary: '#FFFF66', navy: 'red; } body { display:none', accent: '#5EC2FF', violet: '#0000', navySoft: '#17306B' } });
    assert.doesNotMatch(css, /FFFF66|display|#0000;/i);
    assert.match(css, /--brand-accent: #5EC2FF/);
    assert.match(css, /--brand-navy-soft: #17306B/);
    assert.ok(contrastOnWhite('#1F8FE5') >= 3, 'the default blue still reads');
    assert.ok(contrastOnWhite('#FFFF66') < 3);
  });

  await check('admin limits (C): the top admin holds no hidden pass: staff work, signing and other people\'s files stay closed', async () => {
    const access = createAccess({});
    const rootId = access.tree().rootId;
    const admin = { id: 'a', active: true, orgUnitId: rootId, roles: [{ roleId: 'admin', scopeUnitId: rootId }] };
    for (const p of ['staff.requests', 'staff.content', 'sign.requests']) assert.equal(access.can(admin, p), false, p);
    assert.equal(access.inScope(admin, { orgUnitId: rootId }), false, 'no student files');
    assert.throws(() => access.requireRequest({ ...admin, roles: [...admin.roles, { roleId: 'staff', scopeUnitId: rootId }] }, { userId: 'a', student: { orgUnitId: rootId } }, { act: true }), /own_request/);
    const roleMgr = { ...admin, roles: [{ roleId: 'mgr', scopeUnitId: rootId }] };
    access.useOrg({ units: [], roles: [...access.roles(), { id: 'mgr', name: { en: 'M' }, permissions: ['admin.users', 'admin.roles'] }] });
    assert.deepEqual(guard.unheld(access, roleMgr, ['admin.settings', 'admin.users', 'staff.requests']), ['admin.settings']);
    assert.throws(() => guard.assertRolesGrantable(access, roleMgr, [{ roleId: 'admin', scopeUnitId: rootId }]), /cannot_grant_unheld/);
    assert.doesNotThrow(() => guard.assertRolesGrantable(access, admin, ['admin', 'staff'].map((roleId) => ({ roleId, scopeUnitId: rootId }))));
  });

  await check('admin limits (B): unknown setting keys are named; proof fields are allowed', async () => {
    const shape = { a: { b: guard.ANY }, list: [{ x: guard.ANY }], name: guard.LANG };
    assert.deepEqual(guard.unknownKeys({ a: { b: 1, c: 2 }, list: [{ x: 1 }, { y: 2 }], name: { en: 'x', fr: 'y' }, z: 1 }, shape).sort(), ['a.c', 'list.1.y', 'name.fr', 'z']);
    assert.doesNotThrow(() => guard.rejectUnknown({ a: { b: 1 }, password: 'x', code: '1' }, shape));
    assert.throws(() => guard.rejectUnknown({ customCss: 'x' }, shape), (e) => e.status === 400 && e.fields.customCss === 'unknown_setting');
    assert.equal(guard.proofFromHeader, undefined, 'no password is read from a request header');
  });

  await check('admin limits (B): settings are written whole and the version before is kept to put back', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-limits-set-'));
    try {
      const s = createSettings({ appConfig: {}, envState: { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} } });
      s.saveOverrides({ landing: { enabled: true } });
      s.saveOverrides({ landing: { enabled: false } });
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')), { landing: { enabled: false } });
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.previous.json'), 'utf8')), { landing: { enabled: true } });
      assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), [], 'no half-written files');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('admin limits (B): no route edits or removes the change history, and every back-office route is in the route table', async () => {
    const routes = listRoutes(root).map((r) => r.key);
    assert.deepEqual(routes.filter((k) => /audit/.test(k) && !k.startsWith('GET ')), []);
    const listed = new Set(JSON.parse(fs.readFileSync(path.join(root, TABLE), 'utf8')).routes);
    const missing = routes.filter(BACK_OFFICE).filter((k) => !listed.has(k));
    assert.deepEqual(missing, [], `add to ${TABLE}`);
  });
}

async function serverChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-limits-'));
  const dbFile = path.join(tmp, 'db.json');
  const privateDir = path.join(tmp, 'private');
  await require('../../server/db/adapters/json')({ file: dbFile, seed: SAMPLE_SEED }, { root });
  fs.mkdirSync(privateDir, { recursive: true });
  useSampleConfig(privateDir);
  const port = await testPort(process.env.SCX_ADMIN_LIMITS_PORT, 'SCX_ADMIN_LIMITS_PORT');
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1',
      SCX_JSON_FILE: dbFile, SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
      SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  const jars = {};
  const call = async (as, method, url, body, { headers = {}, raw = null } = {}) => {
    const h = { ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers };
    if (jars[as]) h.Cookie = jars[as];
    const res = await fetch(base + url, { method, redirect: 'manual', headers: h, body: raw || (body !== undefined ? JSON.stringify(body) : undefined) });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=')) jars[as] = line.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  };
  const get = (as, url) => call(as, 'GET', url);
  const post = (as, url, body = {}) => call(as, 'POST', url, body);
  const proven = (body = {}) => ({ ...body, password: ADMIN[1] });
  const upload = (as, url, bytes, name, extra = {}) => call(as, 'POST', url, undefined, {
    raw: bytes, headers: { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': encodeURIComponent(name), ...extra },
  });
  const signIn = async (as, identifier, password) => {
    jars[as] = '';
    const r = await post(as, '/api/auth/login', { identifier, password });
    assert.equal(r.status, 200, `${identifier} signs in: ${JSON.stringify(r.data)}`);
    return r.data.user;
  };

  try {
    await waitForServer(server, port, () => log);
    const me = await signIn('admin', ...ADMIN);
    const staffMe = await signIn('staff', 'staff-001', 'scholaryx-staff');
    const adminId = me.id;

    await check('admin limits (A): no setting takes code, styles, head scripts or a free colour, on any settings route', async () => {
      const settings = (await get('admin', '/api/admin/settings')).data.settings;
      const landing = (await get('admin', '/api/admin/landing')).data;
      const template = (await get('admin', '/api/admin/docgen/templates/student_status')).data.template;
      const cases = [
        ['/api/admin/languages', { enabled: ['en', 'th'], default: 'th', fonts: 'x' }, 'fonts'],
        ['/api/admin/timetable/current', { term: '', script: 'x' }, 'script'],
        ['/api/admin/docgen/templates/student_status', { template, css: 'x' }, 'css'],
        ['/api/admin/docgen/templates/student_status/preview', { template, lang: 'en', format: 'svg', html: '<b>x</b>' }, 'html'],
        ['/api/admin/settings', { settings: { ...settings, customCss: 'body{display:none}' } }, 'settings.customCss'],
        ['/api/admin/settings', { settings, headHtml: '<script>x</script>' }, 'headHtml'],
        ['/api/admin/settings', { settings: { ...settings, server: { ...settings.server, port: 80 } } }, 'settings.server.port'],
        ['/api/admin/settings', { settings: { ...settings, privateDir: '/tmp' } }, 'settings.privateDir'],
        ['/api/admin/landing', { ...landing, theme: { primary: '#ff0' } }, 'theme'],
        ['/api/admin/landing', { ...landing, hero: { ...landing.hero, html: '<b>x</b>' } }, 'hero.html'],
        ['/api/site/settings', { menu: [], script: 'alert(1)' }, 'script'],
        ['/api/site/settings', { menu: [{ name: { en: 'x' }, url: '/news', style: 'display:none' }] }, 'menu.0.style'],
        ['/api/site/contact', { intro: { en: 'x', fr: 'y' } }, 'intro.fr'],
        ['/api/admin/network', { allowlist: [], tracking: 'x' }, 'tracking'],
      ];
      for (const [url, body, field] of cases) {
        const r = await post('admin', url, proven(body));
        assert.equal(r.status, 400, `${url} ${field}: ${JSON.stringify(r.data)}`);
        assert.equal((r.data.fields || {})[field], 'unknown_setting', `${url} ${field}: ${JSON.stringify(r.data.fields)}`);
      }
      for (const url of ['/api/admin/branding', '/api/admin/theme', '/api/admin/routes', '/api/admin/files', '/api/admin/schema', '/api/admin/database']) {
        assert.equal((await post('admin', url, proven({ value: 'x' }))).status, 404, url);
      }
      const css = await get('anon', '/brand.css');
      assert.equal(css.status, 200);
      assert.doesNotMatch(css.data, /display|customCss/);
    });

    await check('admin limits (A): links are only http(s), mailto, tel or paths on the site; frames come only from the map check', async () => {
      for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:msgbox(1)', '//evil.example/']) {
        const site = await post('admin', '/api/site/settings', { menu: [{ name: { en: 'x', th: 'x' }, url: bad }] });
        assert.equal(site.data.fields.menu, 'bad_link', bad);
        const land = (await get('admin', '/api/admin/landing')).data;
        const r = await post('admin', '/api/admin/landing', { ...land, hero: { ...land.hero, link: bad } });
        assert.equal(r.data.fields['hero.link'], 'bad_link', bad);
      }
      const page = await post('admin', '/api/site/pages', {
        title: 'Guard <script>alert(1)</script>', published: true,
        blocks: [{ type: 'text', title: '<img src=x onerror=alert(1)>', body: '<script>alert(2)</script> hello' }, { type: 'map', title: 'Map', map: 'https://evil.example/frame' }],
      });
      assert.equal(page.data.fields['blocks.1'], 'bad_map', 'a frame from anywhere but the map embed is refused');
      const saved = await post('admin', '/api/site/pages', { title: 'Guard <script>x</script>', published: true, blocks: [{ type: 'text', title: '<i>T</i>', body: '<script>alert(2)</script> hello' }, { type: 'html', html: '<b>x</b>' }] });
      assert.equal(saved.data.fields['blocks.1'], 'bad_block', 'no free HTML block');
      const ok = await post('admin', '/api/site/pages', { title: 'Guard <script>x</script>', published: true, blocks: [{ type: 'text', title: '<i>T</i>', body: '<script>alert(2)</script> hello' }] });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      const html = (await get('anon', `/edu/${ok.data.page.slug}`)).data;
      assert.doesNotMatch(html, /<script>alert|<i>T<\/i>|onerror/);
    });

    await check('admin limits (A): files get names from the server and are sent back inert', async () => {
      const up = await upload('admin', '/api/site/media/image', await makeWebp(40, 20), '../../../views/admin.html.webp');
      assert.ok([415, 422].includes(up.status), `a name with a code extension is refused before reading: ${up.status}`);
      const pic = await upload('admin', '/api/site/media/image', await makeWebp(40, 20), '../../evil.webp');
      assert.equal(pic.status, 200, JSON.stringify(pic.data));
      assert.match(pic.data.file, /^[0-9a-f]{20}\.webp$/, 'the server names the file');
      const shown = await post('admin', '/api/site/pages', { title: 'Guard picture', published: true, blocks: [{ type: 'image', title: 'P', image: pic.data.file }] });
      assert.equal(shown.status, 200, JSON.stringify(shown.data));
      const served = await get('anon', pic.data.url);
      assert.equal(served.headers.get('content-type'), 'image/webp');
      assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
      assert.match(served.headers.get('content-security-policy') || '', /default-src 'self'/);
      const fake = await upload('admin', '/api/site/media/image', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'logo.webp');
      assert.ok(fake.status >= 400 && fake.status < 500, 'markup posing as a picture is refused');
    });

    await check('admin limits (B): the allowlist must hold the saver\'s address and limits stay usable', async () => {
      const net = (await get('admin', '/api/admin/network')).data;
      const form = { allowlist: net.allowlist, adminOnlyFromAllowlist: false, listedLimits: net.listedLimits, limits: net.limits };
      const lock = await post('admin', '/api/admin/network', proven({ ...form, allowlist: [{ address: '203.0.113.0/24', note: '' }], adminOnlyFromAllowlist: true }));
      assert.equal(lock.data.fields['network.adminOnlyFromAllowlist'], 'would_lock_you_out');
      for (const [key, v, code] of [['apiPerAccount', 0, 'bad_limit'], ['apiPerAccount', -5, 'bad_limit'], ['apiPerAccount', 10, 'limit_too_low'], ['uploads', 2, 'limit_too_low'], ['loginPerAccount', 1, 'limit_too_low'], ['downloads', 10000001, 'bad_limit']]) {
        const r = await post('admin', '/api/admin/network', proven({ ...form, limits: { ...form.limits, [key]: v } }));
        assert.equal(r.data.fields[`limits.${key}`], code, `${key}=${v}`);
      }
      assert.equal((await post('admin', '/api/admin/network', form)).data.error, 'proof_needed');
      assert.equal((await post('admin', '/api/admin/network', proven(form))).status, 200);
    });

    await check('admin limits (B): core systems and the sign-in cannot be switched off; unknown systems are refused', async () => {
      for (const key of ['signin', 'accounts', 'admin', 'twoFactor', 'workflow', 'imports', 'nope']) {
        const r = await post('admin', '/api/admin/features', proven({ changes: { [key]: false } }));
        assert.equal(r.status, 400, key);
      }
    });

    await check('admin limits (B): idle times and role sizes stay usable', async () => {
      for (const idle of [1, 4, -1, 1441, 2.5]) {
        const r = await post('admin', '/api/admin/roles', proven({ id: 'guard_idle', name: { en: 'Idle', th: 'x' }, permissions: ['requests.own'], idleMinutes: idle }));
        assert.equal(r.data.fields && r.data.fields.idleMinutes, 'invalid', `idle ${idle}`);
      }
      const extra = await post('admin', '/api/admin/roles', proven({ id: 'guard_extra', name: { en: 'Extra' }, permissions: [], builtIn: true }));
      assert.equal(extra.status, 400, 'a role cannot claim to be built in');
    });

    await check('admin limits (B): bulk changes are capped, need the password and are recorded', async () => {
      const many = Array.from({ length: 101 }, (_, i) => ({ id: `wf_x${i}`, version: 'v' }));
      assert.equal((await post('admin', '/api/workflow/bulk', { items: many, action: 'approve' })).status, 400, 'at most 100 at once');
      const two = [{ id: 'wf_a', version: 'v' }, { id: 'wf_b', version: 'v' }];
      assert.equal((await post('admin', '/api/workflow/bulk', { items: two, action: 'approve' })).data.error, 'proof_needed');
    });

    let mgr;
    await check('admin limits (B/C): nobody removes, turns off or demotes the last admin, nor hands out admin rights they lack', async () => {
      assert.equal((await post('admin', `/api/admin/users/${adminId}`, proven({ active: false }))).data.error, 'cannot_change_self');
      assert.equal((await post('admin', `/api/admin/users/${adminId}/roles`, proven({ orgUnitId: me.orgUnitId, roles: [] }))).data.error, 'cannot_change_self');
      const role = await post('admin', '/api/admin/roles', proven({ id: 'guard_mgr', name: { en: 'Account manager', th: 'ผู้จัดการบัญชี' }, permissions: ['requests.own', 'admin.users', 'admin.roles'], requireTwoFactor: false }));
      assert.equal(role.status, 201, JSON.stringify(role.data));
      const made = await post('admin', '/api/admin/users', proven({ studentId: 'guard-mgr', email: 'guard.mgr@example.org', name: 'Guard Manager', role: 'student' }));
      assert.equal(made.status, 201, JSON.stringify(made.data));
      const orgs = (await get('admin', '/api/admin/org-units')).data;
      assert.equal((await post('admin', `/api/admin/users/${made.data.user.id}/roles`, proven({ orgUnitId: orgs.rootId, roles: [{ roleId: 'guard_mgr', scopeUnitId: orgs.rootId }] }))).status, 200);
      await signIn('mgr', 'guard-mgr', made.data.temporaryPassword);
      assert.equal((await post('mgr', '/api/me/password', { current: made.data.temporaryPassword, next: 'guard manager password 2569' })).status, 200);
      mgr = { id: made.data.user.id, password: 'guard manager password 2569' };
      const pw = { password: mgr.password };
      assert.equal((await post('mgr', `/api/admin/users/${adminId}`, { active: false, ...pw })).data.error, 'cannot_manage_unheld');
      assert.equal((await post('mgr', `/api/admin/users/${adminId}`, { role: 'staff', allFaculties: true, ...pw })).data.error, 'cannot_manage_unheld');
      assert.equal((await post('mgr', `/api/admin/users/${adminId}/roles`, { orgUnitId: orgs.rootId, roles: [{ roleId: 'staff', scopeUnitId: orgs.rootId }], ...pw })).data.error, 'cannot_manage_unheld');
      assert.equal((await post('mgr', `/api/admin/users/${mgr.id}/roles`, { orgUnitId: orgs.rootId, roles: [{ roleId: 'admin', scopeUnitId: orgs.rootId }], ...pw })).data.error, 'cannot_change_self');
      assert.equal((await post('mgr', '/api/admin/roles/guard_mgr', { permissions: ['requests.own', 'admin.users', 'admin.roles', 'admin.settings'], ...pw })).data.error, 'cannot_grant_unheld');
      assert.equal((await post('mgr', '/api/admin/roles', { id: 'guard_super', name: { en: 'Super' }, permissions: ['admin.audit'], ...pw })).data.error, 'cannot_grant_unheld');
      const other = await post('mgr', '/api/admin/users', { studentId: 'guard-new-admin', email: 'guard.new@example.org', name: 'New Admin', role: 'admin', ...pw });
      assert.equal(other.data.error, 'cannot_grant_unheld');
      assert.equal((await get('mgr', '/api/admin/settings')).status, 403, 'and it cannot open what it does not hold');
    });

    await check('admin limits (C): every important change asks for the password again', async () => {
      const target = (await post('admin', '/api/admin/users', proven({ studentId: 'guard-target', email: 'guard.target@example.org', name: 'Guard Target', role: 'student' }))).data.user;
      const settings = (await get('admin', '/api/admin/settings')).data.settings;
      const net = (await get('admin', '/api/admin/network')).data;
      const site = (await get('admin', '/api/site')).data.settings;
      const asks = [
        ['/api/admin/settings', { settings }],
        ['/api/admin/network', { allowlist: net.allowlist, adminOnlyFromAllowlist: false, listedLimits: net.listedLimits, limits: net.limits }],
        ['/api/admin/secrets', { name: 'SCX_TURNSTILE_SITE_KEY', value: 'x' }],
        ['/api/admin/features', { changes: { avatars: false } }],
        ['/api/admin/languages', { enabled: ['en', 'th'], default: 'th' }],
        [`/api/admin/users/${target.id}/password`, {}],
        [`/api/admin/users/${target.id}/2fa/reset`, {}],
        [`/api/admin/users/${target.id}`, { active: false }],
        [`/api/admin/users/${target.id}`, { email: 'guard.moved@example.org' }],
        [`/api/admin/users/${target.id}/roles`, { orgUnitId: (await get('admin', '/api/admin/org-units')).data.rootId, roles: [{ roleId: 'staff', scopeUnitId: null }] }],
        ['/api/admin/roles', { id: 'guard_proof', name: { en: 'P' }, permissions: [] }],
        ['/api/site/settings', { ...site, folder: 'campus' }],
        ['/api/admin/docgen/templates/student_status', { template: (await get('admin', '/api/admin/docgen/templates/student_status')).data.template }],
      ];
      for (const [url, body] of asks) {
        const r = await post('admin', url, body);
        assert.equal(r.data.error, 'proof_needed', `${url} ${JSON.stringify(body).slice(0, 60)}: ${JSON.stringify(r.data).slice(0, 200)}`);
      }
      const list = Buffer.from('student_id,advisor_id\n', 'utf8');
      assert.equal((await upload('admin', '/api/admin/timetable/import/advisors', list, 'advisors.csv')).data.error, 'proof_needed', 'a timetable file replaces a whole list');
      assert.equal((await upload('admin', '/api/admin/timetable/import/advisors', list, 'advisors.csv', { 'X-Scholaryx-Proof': ADMIN[1] })).data.error, 'proof_header_removed', 'a password in a header is refused, never read');
      assert.equal((await post('admin', '/api/proof/token', { purpose: 'timetable_import', password: 'not the password' })).data.error, 'wrong_password');
      assert.equal((await post('admin', `/api/admin/users/${target.id}/password`, proven())).status, 200);
      const audit = (await get('admin', '/api/admin/audit')).data.entries.map((e) => e.action);
      for (const a of ['user_password_reset', 'role_created', 'user_roles_changed']) assert.ok(audit.includes(a), a);
    });

    await check('admin limits (C): a system that is off answers 404 to the top admin too', async () => {
      assert.equal((await post('admin', '/api/admin/features', proven({ changes: { website: false, landing: false } }))).status, 200);
      for (const url of ['/api/site', '/api/admin/landing']) assert.equal((await get('admin', url)).status, 404, url);
      assert.equal((await post('admin', '/api/site/settings', proven({ menu: [] }))).status, 404);
      assert.equal((await post('admin', '/api/admin/features', proven({ changes: { website: true, landing: true } }))).status, 200);
      assert.equal((await get('admin', '/api/site')).status, 200);
      assert.equal((await post('admin', '/api/admin/features', proven({ changes: { academics: false } }))).status, 200);
      for (const url of ['/api/admin/timetable', '/api/academics/overview']) assert.equal((await get('admin', url)).status, 404, url);
      assert.equal((await post('admin', '/api/admin/timetable/current', { term: '' })).status, 404);
      assert.equal((await post('admin', '/api/admin/features', proven({ changes: { academics: true } }))).status, 200);
      assert.equal((await get('admin', '/api/admin/timetable')).status, 200);
    });

    await check('admin limits (C): staff work, signing and other people\'s files stay closed to the top admin', async () => {
      assert.equal((await get('admin', '/api/staff/requests')).status, 403);
      assert.equal((await get('admin', '/api/staff/summary')).status, 403);
      assert.equal((await get('admin', '/api/teacher/requests')).status, 403);
      const reqs = (await get('staff', '/api/staff/requests')).data.requests || [];
      const withFile = reqs.find((r) => (r.files || []).length);
      if (withFile) assert.ok([403, 404].includes((await get('admin', `/api/files/${withFile.files[0].id}`)).status), 'a student\'s file');
      for (const url of ['/api/academics/overview', '/api/academics/courses', '/api/docgen/templates', '/api/docgen/students?q=6400']) assert.equal((await get('admin', url)).status, 403, url);
      const ask = { templateKey: 'student_status', subjectUserId: 'u-demo-student', lang: 'en', fields: { purpose: 'admin limits', year: '3' } };
      assert.equal((await post('admin', '/api/docgen/issue', proven(ask))).status, 403, 'the top admin issues no certificates');
    });

    await check('admin limits (C): staff issue no documents for themselves, and opening someone else\'s document is recorded', async () => {
      const ask = { templateKey: 'student_status', lang: 'en', fields: { purpose: 'admin limits', year: '3' }, password: 'scholaryx-staff' };
      assert.equal((await post('staff', '/api/docgen/issue', { ...ask, subjectUserId: staffMe.id })).data.error, 'own_request');
      assert.equal((await post('staff', '/api/docgen/issue', { ...ask, subjectUserId: 'u-demo-student', note: 'x' })).data.fields.note, 'unknown_setting');
      const made = await post('staff', '/api/docgen/issue', { ...ask, subjectUserId: 'u-demo-student' });
      assert.equal(made.status, 201, JSON.stringify(made.data));
      const pdf = await get('staff', `/api/docgen/documents/${made.data.document.id}/pdf`);
      assert.equal(pdf.status, 200);
      assert.equal((await get('staff', `/api/docgen/documents?offset=${'9'.repeat(40)}`)).status, 200, 'a huge offset is only a page with nothing on it');
      const audit = (await get('admin', '/api/admin/audit')).data.entries;
      assert.ok(audit.some((e) => e.action === 'document_opened' && e.by === staffMe.id && e.ip), 'document_opened with the address');
    });

    await check('admin limits (B): the change history is append-only and its chain still checks out', async () => {
      for (const [m, url] of [['POST', '/api/admin/audit'], ['DELETE', '/api/admin/audit'], ['POST', '/api/admin/audit/search']]) {
        assert.ok([404, 405].includes((await call('admin', m, url, proven())).status), `${m} ${url}`);
      }
      const r = await get('admin', '/api/admin/audit');
      assert.equal(r.data.integrity.ok, true, JSON.stringify(r.data.integrity));
      assert.ok(r.data.integrity.lines > 10);
      assert.ok(fs.existsSync(path.join(privateDir, 'settings.previous.json')), 'the settings before the last save are kept');
    });
  } finally {
    server.kill();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function adminLimitChecks({ check, root }) {
  await unitChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { adminLimitChecks };
