'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');
const languages = require('../../server/lib/languages');
const { renderMail } = require('../../server/lib/mail-layout');
const { createMailNotices } = require('../../server/lib/mail-notices');
const { createWorkflowMail } = require('../../server/lib/workflow/mail');

const ACCOUNTS = {
  student: ['64000001', 'scholaryx-demo'],
  staff: ['staff-001', 'scholaryx-staff'],
  admin: ['admin', 'scholaryx-admin'],
};

const clone = (v) => JSON.parse(JSON.stringify(v));
function fakeSettings(base = {}, overrides = {}) {
  let saved = clone(overrides);
  return {
    get: () => ({ ...clone(base), ...clone(saved) }),
    getOverrides: () => clone(saved),
    saveOverrides: (next) => { saved = clone(next); },
  };
}
const withLangs = (enabled, def) => fakeSettings({}, { languages: { enabled, default: def } });

async function importModule(file) {
  const src = fs.readFileSync(file, 'utf8').replace(/^import [^;]+;\r?\n/gm, '');
  return import(`data:text/javascript;base64,${Buffer.from(`const appHeaders = () => ({});\n${src}`).toString('base64')}`);
}

async function unitChecks({ check, root }) {
  await check('languages: the registry lists English first, then Thai, and each has its words file', async () => {
    assert.deepEqual(languages.codes(), ['en', 'th']);
    for (const l of languages.list()) {
      assert.ok(l.name.en && l.name.th && l.native && ['BE', 'CE'].includes(l.era), l.code);
      assert.ok(fs.existsSync(path.join(root, 'public', 'i18n', `${l.code}.json`)), `public/i18n/${l.code}.json`);
    }
    const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
    const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
    assert.deepEqual(Object.keys(en).sort(), Object.keys(th).sort());
  });

  await check('languages: at least one stays on, the default must be on, unknown codes are refused', async () => {
    const s = withLangs(['en', 'th'], 'en');
    const code = (input) => {
      try {
        languages.plan(input, s);
        return 'ok';
      } catch (err) {
        return err.code;
      }
    };
    assert.equal(code({ enabled: [], default: 'en' }), 'languages_none');
    assert.equal(code({ enabled: ['th'], default: 'en' }), 'default_not_enabled');
    assert.equal(code({ enabled: ['en', 'xx'], default: 'en' }), 'invalid_fields');
    assert.equal(code({ enabled: 'en', default: 'en' }), 'invalid_fields');
    assert.equal(code({ enabled: ['th', 'en'], default: 'th' }), 'ok');
    const p = languages.save(s, { enabled: ['th'], default: 'th' });
    assert.deepEqual(p.turnedOff, ['en']);
    assert.deepEqual(s.get().languages, { enabled: ['th'], default: 'th' });
    assert.deepEqual(languages.normalize({ enabled: ['th'], default: 'en' }), { enabled: ['th'], default: 'th' });
    assert.deepEqual(languages.normalize({ enabled: [] }), { enabled: ['en', 'th'], default: 'en' });
  });

  await check('languages: the first start keeps the earlier default (Thai) on an old installation and picks English on a new one', async () => {
    const fresh = fakeSettings();
    assert.deepEqual(languages.start(fresh, { envState: { fileValues: {} }, oldDefault: 'th' }), { existing: false, enabled: ['en', 'th'], default: 'en' });
    assert.equal(languages.defaultLang(fresh), 'en');
    assert.equal(languages.start(fresh, { oldDefault: 'th' }), null, 'moved once only');
    const old = fakeSettings({}, { landing: { enabled: true } });
    assert.equal(languages.start(old, { oldDefault: 'th' }).default, 'th');
    assert.deepEqual(old.getOverrides().landing, { enabled: true }, 'other settings stay');
    const keysOnly = fakeSettings();
    assert.equal(languages.start(keysOnly, { envState: { fileValues: { SCX_FILES_KEY: 'k' } }, oldDefault: 'th' }).default, 'th', 'secrets made by an earlier start count as an old installation');
    const installer = fakeSettings({ languages: { enabled: ['th'], default: 'th' } });
    assert.equal(languages.start(installer, { oldDefault: 'en' }), null, 'a value in the installer config is kept');
    assert.deepEqual(installer.getOverrides(), {});
  });

  await check('languages: ?lang= beats the cookie, the cookie beats the person, a language that is off falls back to the default', async () => {
    const both = withLangs(['en', 'th'], 'th');
    const req = (url, cookie = '') => ({ url, headers: { cookie } });
    assert.equal(languages.negotiate(req('/x?lang=en', 'scx_lang=th'), both, { lang: 'th' }), 'en');
    assert.equal(languages.negotiate(req('/x', 'scx_lang=en'), both, { lang: 'th' }), 'en');
    assert.equal(languages.negotiate(req('/x'), both, { lang: 'en' }), 'en');
    assert.equal(languages.negotiate(req('/x'), both), 'th');
    const thOnly = withLangs(['th'], 'th');
    assert.equal(languages.negotiate(req('/x?lang=en', 'scx_lang=en'), thOnly, { lang: 'en' }), 'th');
    assert.equal(languages.forUser({ lang: 'en' }, thOnly), 'th');
    assert.equal(languages.negotiate(req('/x?lang=<script>'), both), 'th');
  });

  await check('languages: pick() uses the asked language, then the default, then any language that has words', async () => {
    const s = withLangs(['en', 'th'], 'th');
    assert.equal(languages.pick({ en: 'Hello', th: 'สวัสดี' }, 'en', s), 'Hello');
    assert.equal(languages.pick({ en: '', th: 'สวัสดี' }, 'en', s), 'สวัสดี');
    assert.equal(languages.pick({ en: 'Hello', th: ' ' }, 'th', s), 'Hello');
    assert.equal(languages.pick({ fr: 'Bonjour' }, 'th', s), 'Bonjour');
    assert.equal(languages.pick('plain', 'th', s), 'plain');
    assert.equal(languages.pick(null, 'th', s), '');
    assert.equal(languages.nameMissing({ en: '', th: 'ไทย' }, s), true, 'English names are required while English is on, even when Thai is the default');
    assert.equal(languages.nameMissing({ en: 'Hello', th: '' }, s), false, 'Thai is optional while English is on');
    assert.equal(languages.requiredLang(withLangs(['en', 'th'], 'th')), 'en');
    assert.equal(languages.requiredLang(withLangs(['th'], 'th')), 'th', 'with English off the default language is required');
    assert.equal(languages.nameMissing({ en: '', th: 'ไทย' }, withLangs(['th'], 'th')), false, 'not while it is off');
    assert.equal(languages.nameMissing({ en: '', th: '' }, withLangs(['th'], 'th')), true);
  });

  await check('languages: dates are Buddhist era in Thai and Common era in English, on the server and on the pages', async () => {
    const at = '2026-11-22T03:04:00Z';
    assert.match(languages.formatDate(at, { lang: 'th' }), /2569/);
    assert.doesNotMatch(languages.formatDate(at, { lang: 'th' }), /2026/);
    assert.match(languages.formatDate(at, { lang: 'en' }), /^22 November 2026$/);
    assert.match(languages.formatDate(at, { lang: 'en', withTime: true, timeZone: 'UTC' }), /03:04/);
    assert.equal(languages.formatDate('not a date', { lang: 'th' }), '');
    assert.equal(languages.yearOf(2027, 'th'), 2570);
    assert.equal(languages.yearOf(2027, 'en'), 2027);
    const saved = { document: globalThis.document, location: globalThis.location };
    try {
      globalThis.document = { cookie: '', documentElement: { lang: 'en', hasAttribute: () => false, dataset: {} } };
      const web = await importModule(path.join(root, 'public', 'js', 'core', 'i18n.js'));
      assert.match(web.formatDate(at, { lang: 'th' }), /2569/);
      assert.match(web.formatDate(at, { lang: 'en' }), /2026/);
      assert.equal(web.formatDate('', { lang: 'en' }), '');
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    }
  });

  await check('languages: fields of a language that is off are hidden in every form from one place, and every form marks its one-language fields', async () => {
    const src = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'i18n.js'), 'utf8');
    assert.match(src, /\[data-lang\]\$\{LANGUAGES\.map\(\(l\) => `:not\(\[data-lang="\$\{l\.code\}"\]\)`\)\.join\(''\)\}\{display:none !important\}/);
    for (const [file, count] of [['views/staff.html', 8], ['views/site.html', 18]]) {
      const html = fs.readFileSync(path.join(root, file), 'utf8');
      assert.equal((html.match(/<div class="field" data-lang="(th|en)">/g) || []).length, count, file);
      const unmarked = [...html.matchAll(/<div class="field">\s*<label class="field__label" for="[^"]*-(th|en)"/g)];
      assert.deepEqual(unmarked.map((m) => m[0]), [], `${file}: one-language fields without data-lang`);
    }
    for (const file of ['public/js/pages/admin-org.js', 'public/js/pages/admin-roles.js', 'public/js/pages/admin-flows.js', 'public/js/components/field-builder.js', 'public/js/pages/admin-landing.js', 'public/js/components/block-editor.js']) {
      assert.match(fs.readFileSync(path.join(root, file), 'utf8'), /'data-lang'/, file);
    }
  });

  await check('languages: one rule for every form: English is required while it is on (otherwise the default language), others optional, and with one language on the label has no language at all', async () => {
    const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
    const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
    const saved = { document: globalThis.document, location: globalThis.location, fetch: globalThis.fetch, CSSStyleSheet: globalThis.CSSStyleSheet };
    try {
      let dict = en;
      globalThis.location = { search: '', protocol: 'http:' };
      globalThis.fetch = async () => ({ json: async () => dict });
      globalThis.CSSStyleSheet = class { replaceSync() {} };
      globalThis.document = { cookie: '', adoptedStyleSheets: [], querySelectorAll: () => [], documentElement: { lang: 'en', hasAttribute: () => false, getAttribute: () => null, dataset: {} } };
      const web = await importModule(path.join(root, 'public', 'js', 'core', 'i18n.js'));
      const use = async (enabled, def, words) => {
        dict = words;
        globalThis.document.cookie = `scx_lang=${def}`;
        await web.initI18n(def, { enabled, default: def });
      };
      await use(['en', 'th'], 'en', en);
      assert.equal(web.requiredLanguage(), 'en');
      assert.equal(web.langLabel('Name', 'en', { need: 'required' }), 'Name (English)');
      assert.equal(web.langLabel('Name', 'th', { need: 'required' }), 'Name (Thai, optional)');
      assert.equal(web.langLabel('Details', 'en', { need: 'optional' }), 'Details (English, optional)');
      assert.equal(web.langLabel('Address', 'th'), 'Address (Thai)');
      assert.equal(web.textLine({ th: 'ทุน', en: 'Grants' }, '/grants'), 'ทุน | Grants | /grants');
      assert.equal(web.lineFormat('link'), 'Thai | English | link');
      await use(['en', 'th'], 'th', en);
      assert.equal(web.requiredLanguage(), 'en', 'English stays the required language while it is on, whatever the default');
      assert.equal(web.langLabel('Name', 'en', { need: 'required' }), 'Name (English)');
      assert.equal(web.langLabel('Name', 'th', { need: 'required' }), 'Name (Thai, optional)');
      await use(['en'], 'en', en);
      assert.equal(web.langLabel('Name', 'en', { need: 'required' }), 'Name', 'one language: no language and no "optional"');
      assert.equal(web.langLabel('Details', 'en', { need: 'optional' }), 'Details (optional)');
      assert.equal(web.langLabel('Address', 'en'), 'Address');
      assert.equal(web.textLine({ th: 'ทุน', en: 'Grants' }, '/grants'), 'Grants | /grants', 'a line holds only the languages that are on');
      assert.equal(web.lineFormat('link'), 'English | link');
      const grants = [{ name: { th: 'ทุน', en: 'Scholarships' }, url: '/grants' }];
      assert.deepEqual(web.readLines(['Scholarships | /grants'], grants), [{ text: { th: 'ทุน', en: 'Scholarships' }, rest: ['/grants'] }], 'the words of the language that is off stay');
      assert.deepEqual(web.readLines(['Grants | /grants'], grants)[0].text, { th: 'ทุน', en: 'Grants' }, 'renamed, same address: the hidden words stay');
      assert.deepEqual(web.readLines(['Library | /library'], grants)[0].text, { en: 'Library' }, 'another link never takes the hidden words of the one it replaced');
      const thaiOnly = [{ name: { th: 'ห้องสมุด', en: '' }, url: '/library' }, { name: { th: 'หอพัก' }, url: '' }];
      const shown = thaiOnly.map((item) => web.textLine(item.name, item.url));
      assert.deepEqual(shown, ['ห้องสมุด | /library', 'หอพัก'], 'a line whose only words are in the language that is off is never blank');
      assert.deepEqual(web.readLines(shown, thaiOnly).map((line) => line.text), [{ th: 'ห้องสมุด', en: '' }, { th: 'หอพัก', en: '' }], 'saved unchanged: nothing is lost and nothing moves to the other language');
      assert.deepEqual(web.readLines([shown[1], shown[0]], thaiOnly).map((line) => line.text.th), ['หอพัก', 'ห้องสมุด'], 'moved lines keep their own words');
      const twins = [{ name: { th: 'ติดต่อคณะ', en: 'Contact' }, url: '/a' }, { name: { th: 'ติดต่อกอง', en: 'Contact' }, url: '/b' }];
      assert.deepEqual(web.readLines(['Contact | /a', 'Contact | /b'], twins).map((line) => line.text.th), ['ติดต่อคณะ', 'ติดต่อกอง'], 'lines with the same shown words keep their own');
      await use(['th'], 'th', th);
      assert.equal(web.requiredLanguage(), 'th');
      assert.equal(web.langLabel('ชื่อ', 'th', { need: 'required' }), 'ชื่อ');
      assert.equal(web.lineFormat(), 'ภาษาไทย');
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    }
    const suffix = /\((?:English|Thai|ไทย|อังกฤษ|ภาษาไทย|ภาษาอังกฤษ)(?:, optional)?\)|(?:ภาษาไทย|ภาษาอังกฤษ)\s*\(ไม่บังคับ\)$/;
    assert.deepEqual(Object.keys(en).filter((k) => suffix.test(en[k]) || suffix.test(th[k])), [], 'no label names its language itself');
    for (const file of ['views/staff.html', 'views/site.html']) {
      const html = fs.readFileSync(path.join(root, file), 'utf8');
      const labels = [...html.matchAll(/<div class="field" data-lang="(?:th|en)">\s*<label class="field__label"[^>]*>/g)].map((m) => m[0]);
      assert.ok(labels.length > 0 && labels.every((l) => l.includes('data-i18n-field=')), `${file}: labels of one language are made by langLabel`);
    }
    for (const file of ['public/js/pages/admin-org.js', 'public/js/pages/admin-roles.js', 'public/js/pages/admin-flows.js', 'public/js/components/field-builder.js', 'public/js/pages/admin-landing.js', 'public/js/pages/admin-docgen.js', 'public/js/pages/academics-ui.js']) {
      assert.match(fs.readFileSync(path.join(root, file), 'utf8'), /import \{[^}]*\blangLabel\b[^}]*\} from '\.\.\/core\/i18n\.js'/, file);
    }
    const flows = require(path.join(root, 'server', 'lib', 'workflow', 'flows.js'));
    const step = (name) => [{ id: 's1', name, approvers: [{ kind: 'advisor' }] }];
    assert.throws(() => flows.cleanSteps(step({ th: 'ขั้น' }), { settings: withLangs(['en', 'th'], 'en') }), (e) => e.fields && e.fields['steps.0.name'] === 'required');
    assert.equal(flows.cleanSteps(step({ th: 'ขั้น' }), { settings: withLangs(['th'], 'th') })[0].name.th, 'ขั้น');
    const { cleanFields } = require(path.join(root, 'server', 'lib', 'form-fields.js'));
    assert.throws(() => cleanFields([{ type: 'text', label: { th: 'เหตุผล' } }], { settings: withLangs(['en', 'th'], 'en') }), (e) => e.fields['fields.0.label'] === 'required');
    assert.throws(() => cleanFields([{ type: 'select', label: { en: 'Pick' }, options: [{ th: 'ก' }] }], { settings: withLangs(['en'], 'en') }), (e) => e.fields['fields.0.options'] === 'required');
    assert.equal(cleanFields([{ type: 'text', label: { th: 'เหตุผล' } }], { settings: withLangs(['th'], 'th') })[0].label.th, 'เหตุผล');
    const T = require(path.join(root, 'server', 'lib', 'docgen', 'templates.js'));
    const tpl = JSON.parse(JSON.stringify(T.DEFAULT_TEMPLATES[0]));
    tpl.body.en = [];
    tpl.name.en = '';
    assert.throws(() => T.cleanTemplate(tpl, { key: tpl.key, required: 'en' }), (e) => e.code === 'invalid_fields');
    assert.equal(T.cleanTemplate(tpl, { key: tpl.key, required: 'th' }).name.th, tpl.name.th, 'with English off an English version is not needed');
    const imports = require(path.join(root, 'server', 'lib', 'imports'));
    require(path.join(root, 'server', 'lib', 'imports', 'org-units.js'));
    require(path.join(root, 'server', 'lib', 'academics', 'imports.js'));
    for (const type of imports.listTypes()) {
      for (const [enabled, def] of [[['en', 'th'], 'en'], [['en', 'th'], 'th'], [['en'], 'en'], [['th'], 'th']]) {
        const cols = imports.columnsOf(type, withLangs(enabled, def));
        const off = cols.filter((c) => c.lang && !enabled.includes(c.lang)).map((c) => c.key);
        assert.deepEqual(off, [], `${type.key}: no column of a language that is off`);
        for (const c of cols.filter((x) => x.lang && x.required)) assert.equal(c.lang, enabled.includes('en') ? 'en' : def, `${type.key}.${c.key}: only English (or the default while English is off) is required`);
        const groups = type.columns.filter((c) => c.lang && c.required).map((c) => c.key.replace(/_(en|th)$/, ''));
        const main = enabled.includes('en') ? 'en' : def;
        for (const g of new Set(groups)) assert.ok(cols.some((c) => c.key === `${g}_${main}` && c.required), `${type.key}.${g}_${main} is required`);
      }
    }
  });

  await check('languages: an academic file without the language that is off keeps its words and line breaks, round-trips, and the preview shows only the file', async () => {
    const imports = require(path.join(root, 'server', 'lib', 'imports'));
    require(path.join(root, 'server', 'lib', 'academics', 'imports.js'));
    for (const [main, off] of [['th', 'en'], ['en', 'th']]) {
      const stored = { code: 'LP101', name: { [main]: 'Shown', [off]: 'Stored elsewhere' }, credits: 3, creditPattern: '', unitId: null, prerequisites: [], description: { [main]: '', [off]: 'First line\nSecond line' }, active: true };
      const ctx = {
        settings: withLangs([main], main), user: { id: 'u' }, db: { listCourses: async () => [clone(stored)] },
        access: { tree: () => ({ rootId: 'r', byId: new Map(), list: [] }), loaded: () => false, can: () => true },
      };
      const preview = async (text) => {
        let record = null;
        const data = await imports.preview(imports.getType('courses'), Buffer.from(text), ctx, { save: (id, r) => { record = r; return 't'; } });
        return { data, record };
      };
      const same = await preview(`code,name_${main},credits\nLP101,Shown,3\n`);
      assert.deepEqual([same.data.invalid, same.data.ready, same.data.unchanged], [0, 0, 1], `${main} only: nothing to change`);
      const changed = await preview(`code,name_${main},credits\nLP101,Renamed,3\n`);
      assert.equal(changed.data.invalid, 0, JSON.stringify(changed.data.errors));
      assert.equal(changed.record.items[0].value.name[off], 'Stored elsewhere');
      assert.equal(changed.record.items[0].value.description[off], 'First line\nSecond line');
      assert.ok(!JSON.stringify(changed.data.sample).includes('Stored elsewhere'), 'the preview holds only what the file had');
      assert.equal(changed.data.columns.filter((c) => c.endsWith(`_${off}`)).length, 0);
    }
    const landing = require(path.join(root, 'server', 'lib', 'landing.js'));
    const input = { buttons: { news: { enabled: true, url: '/news', title: { th: 'ข่าว' } } } };
    const errors = (settings) => landing.validate(input, landing.normalize({}), settings).errors;
    assert.equal(errors(withLangs(['en', 'th'], 'en'))['buttons.news.title'], 'title_required');
    assert.equal(errors(withLangs(['th'], 'th'))['buttons.news.title'], undefined);
  });

  await check('languages: each email goes out in the language of the person it is for (or the default)', async () => {
    const sent = [];
    const mailer = { enabled: true, send: (m) => sent.push(m), onLimit() {} };
    const settings = { ...withLangs(['en', 'th'], 'th'), audit() {} };
    const notices = createMailNotices({ mailer, settings, branding: { institution: { name: 'Example University', nameLocal: 'มหาวิทยาลัยตัวอย่าง' } } });
    const person = (lang) => ({ id: `u-${lang}`, name: 'Somchai', email: `${lang || 'none'}@example.org`, studentId: '64000001', lang });
    notices.twoFactorOn(person('en'));
    notices.twoFactorOn(person('th'));
    notices.twoFactorOn(person(null));
    assert.deepEqual(sent.map((m) => m.subject), [
      '[Scholaryx] Two-step sign-in turned on', '[Scholaryx] เปิดใช้การยืนยันสองขั้นตอน', '[Scholaryx] เปิดใช้การยืนยันสองขั้นตอน',
    ]);
    assert.ok(/Dear Somchai/.test(sent[0].text) && !/เรียน/.test(sent[0].text + sent[0].html), 'English only');
    assert.ok(/เรียน Somchai/.test(sent[1].text) && !/Dear /.test(sent[1].text + sent[1].html), 'Thai only');
    assert.match(sent[0].html, /<html lang="en">/);
    sent.length = 0;
    const enOnly = { ...withLangs(['en'], 'en'), audit() {} };
    createMailNotices({ mailer, settings: enOnly, branding: {} }).twoFactorOn(person('th'));
    assert.equal(sent[0].subject, '[Scholaryx] Two-step sign-in turned on', 'a language that is off falls back to the default');
    sent.length = 0;
    const letters = createMailNotices({ mailer, settings, branding: {} });
    createWorkflowMail(letters).caseDelegated(person('en'), { name: 'A' }, { startsAt: '2026-11-22T00:00:00Z', endsAt: '2026-11-29T00:00:00Z' });
    createWorkflowMail(letters).caseDelegated(person('th'), { name: 'A' }, { startsAt: '2026-11-22T00:00:00Z', endsAt: '2026-11-29T00:00:00Z' });
    assert.ok(sent[0].text.includes('2026') && !sent[0].text.includes('2569'), sent[0].text);
    assert.ok(sent[1].text.includes('2569'), sent[1].text);
    const both = renderMail({ heading: { th: 'หัว', en: 'Head' }, body: { th: ['ไทย'], en: ['English'] }, rows: [{ th: 'ก', en: 'A', value: { th: 'ค่า', en: 'Value' } }] });
    assert.ok(both.text.includes('ค่า · Value') && both.text.includes('English'), 'without a language the letter keeps both');
  });
}

async function serverChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-languages-'));
  const dbFile = path.join(tmp, 'db.json');
  const privateDir = path.join(tmp, 'private');
  await require('../../server/db/adapters/json')({ file: dbFile, seed: SAMPLE_SEED }, { root });
  fs.mkdirSync(privateDir, { recursive: true });
  useSampleConfig(privateDir);
  const appFile = path.join(privateDir, 'config', 'app.json');
  const app = JSON.parse(fs.readFileSync(appFile, 'utf8'));
  delete app.languages;
  fs.writeFileSync(appFile, JSON.stringify(app));

  const port = await testPort(process.env.SCX_LANGUAGES_PORT, 'SCX_LANGUAGES_PORT');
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
  const call = async (as, method, url, body, headers = {}) => {
    const h = { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(url.startsWith('/api/') ? {} : { Accept: 'text/html' }), ...headers };
    if (jars[as] && !h.Cookie) h.Cookie = jars[as];
    const res = await fetch(base + url, { method, redirect: 'manual', headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=') && as !== 'anon') jars[as] = line.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  };
  const get = (as, url, headers) => call(as, 'GET', url, undefined, headers);
  const htmlLang = (html) => (/<html lang="([a-z]{2})"/.exec(html) || [])[1];
  const save = (enabled, def, password = ACCOUNTS.admin[1]) => call('admin', 'POST', '/api/admin/languages', { enabled, default: def, ...(password ? { password } : {}) });

  try {
    await waitForServer(server, port, () => log);
    for (const [as, [identifier, password]] of Object.entries(ACCOUNTS)) {
      const r = await call(as, 'POST', '/api/auth/login', { identifier, password });
      assert.equal(r.status, 200, `${as} signs in`);
    }

    await check('languages (server): a new installation starts in English with both languages on, and says so once', async () => {
      assert.match(log, /\[languages\] new installation, default language: en/);
      const saved = JSON.parse(fs.readFileSync(path.join(privateDir, 'settings.json'), 'utf8'));
      assert.deepEqual(saved.languages, { enabled: ['en', 'th'], default: 'en' });
      const b = (await get('anon', '/api/branding')).data;
      assert.equal(b.locale, 'en');
      assert.deepEqual(b.languages.enabled, ['en', 'th']);
      assert.equal(b.languages.default, 'en');
      assert.deepEqual(b.languages.list.map((l) => l.code), ['en', 'th']);
      const login = (await get('anon', '/login')).data;
      assert.equal(htmlLang(login), 'en');
      assert.match(login, /data-langs="en th"/);
      assert.equal(htmlLang((await get('anon', '/login?lang=th')).data), 'th');
      assert.equal(htmlLang((await get('anon', '/login', { Cookie: 'scx_lang=th' })).data), 'th');
    });

    await check('languages (server): only admins read or change the languages; a change needs the password and is recorded', async () => {
      assert.equal((await get('anon', '/api/admin/languages')).status, 401);
      assert.equal((await get('staff', '/api/admin/languages')).status, 403);
      assert.equal((await call('staff', 'POST', '/api/admin/languages', { enabled: ['en'], default: 'en', password: ACCOUNTS.staff[1] })).status, 403);
      const state = (await get('admin', '/api/admin/languages')).data;
      assert.deepEqual(state.languages.map((l) => l.code), ['en', 'th']);
      assert.equal((await save(['en'], 'en', null)).data.error, 'proof_needed');
      assert.equal((await save([], 'en')).data.error, 'languages_none');
      assert.equal((await save(['th'], 'en')).data.error, 'default_not_enabled');
      assert.equal((await save(['en', 'zz'], 'en')).status, 400);
      assert.equal((await save(['en', 'th'], 'en')).status, 200, 'nothing changed');
      const r = await save(['en', 'th'], 'th');
      assert.equal(r.status, 200);
      assert.equal(r.data.default, 'th');
      const audit = (await get('admin', '/api/admin/audit')).data.entries.filter((e) => e.action === 'languages_changed');
      assert.equal(audit.length, 1);
      assert.match(audit[0].name, /default th/);
      assert.equal(htmlLang((await get('anon', '/login')).data), 'th');
    });

    await check('languages (server): a person keeps a language in their profile; their pages open in it and a language that is off is refused', async () => {
      const r = await call('student', 'POST', '/api/me/language', { lang: 'en' });
      assert.equal(r.status, 200);
      assert.equal(r.data.user.lang, 'en');
      assert.ok(r.headers.getSetCookie().some((c) => /^scx_lang=en;/.test(c) && !/HttpOnly/i.test(c)), 'the page can read the choice');
      assert.equal((await get('student', '/api/me')).data.user.lang, 'en');
      assert.equal(htmlLang((await get('student', '/profile')).data), 'en', 'no cookie: the person\'s own language');
      assert.equal(htmlLang((await get('student', '/profile', { Cookie: `${jars.student}; scx_lang=th` })).data), 'th', 'the cookie of this browser comes first');
      assert.equal((await call('student', 'POST', '/api/me/language', { lang: 'zz' })).status, 400);
      const saved = JSON.parse(fs.readFileSync(dbFile, 'utf8')).users.find((u) => u.studentId === '64000001');
      assert.equal(saved.lang, 'en');
    });

    await check('languages (server): with only English on, no page offers a language button, ?lang=th gets English, and Thai content stays', async () => {
      assert.equal((await save(['en'], 'en')).status, 200);
      const b = (await get('anon', '/api/branding')).data;
      assert.deepEqual(b.languages.enabled, ['en']);
      for (const url of ['/login?lang=th', '/forgot?lang=th', '/verify?lang=th']) {
        const r = await get('anon', url, { Cookie: 'scx_lang=th' });
        if (r.status !== 200) continue;
        assert.equal(htmlLang(r.data), 'en', url);
        assert.match(r.data, /data-langs="en"/, url);
      }
      const front = await get('anon', '/?lang=th');
      assert.equal(front.status, 200);
      assert.equal(htmlLang(front.data), 'en');
      assert.doesNotMatch(front.data, /hreflang="th"|\?lang=th/, 'no Thai links on the front page');
      assert.ok(!front.headers.getSetCookie().some((c) => c.startsWith('scx_lang=th')), 'no Thai cookie');
      for (const url of ['/news', '/programs', '/edu/']) {
        const r = await get('anon', url);
        if (r.status !== 200) continue;
        assert.doesNotMatch(r.data, /hreflang="th"|lang=th/, url);
      }
      const missing = await get('anon', '/no-such-page?lang=th');
      assert.equal(missing.status, 404);
      assert.equal(htmlLang(missing.data), 'en');
      assert.doesNotMatch(missing.data, /\?lang=th/);
      const sitemap = (await get('anon', '/sitemap.xml')).data;
      assert.doesNotMatch(sitemap, /lang=th|xhtml:link/);
      assert.equal(htmlLang((await get('student', '/profile', { Cookie: `${jars.student}; scx_lang=th` })).data), 'en');
      assert.equal((await call('student', 'POST', '/api/me/language', { lang: 'th' })).status, 400, 'Thai cannot be picked while it is off');
      const news = (await get('student', '/api/announcements')).data.announcements;
      assert.ok(news.some((a) => a.title && a.title.th), 'Thai text is kept');
      assert.ok((await get('admin', '/console')).data.includes('id="languages"'));
    });

    await check('languages (server): with only Thai on, everything is Thai; the default cannot be switched off; turning both back on brings the buttons back', async () => {
      assert.equal((await save(['th'], 'en')).data.error, 'default_not_enabled');
      assert.equal((await save(['th'], 'th')).status, 200);
      assert.equal(htmlLang((await get('anon', '/login?lang=en', { Cookie: 'scx_lang=en' })).data), 'th');
      assert.equal(htmlLang((await get('student', '/profile')).data), 'th', 'the person picked English, which is off now');
      assert.doesNotMatch((await get('anon', '/?lang=en')).data, /hreflang="en"|\?lang=en/);
      assert.equal((await get('anon', '/api/imports/types')).status, 401);
      assert.equal((await save(['en', 'th'], 'en')).status, 200);
      const front = (await get('anon', '/')).data;
      assert.match(front, /hreflang="th"/);
      assert.equal(htmlLang((await get('student', '/profile')).data), 'en', 'the person\'s choice is back');
    });

    await check('languages (server): imports, exports and forms ask only for the languages that are on, require the main one, and keep the words of a language that is off', async () => {
      const upload = async (type, text) => {
        const res = await fetch(`${base}/api/imports/${type}/preview`, {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'units.csv', Cookie: jars.admin }, body: Buffer.from(text, 'utf8'),
        });
        return { status: res.status, data: await res.json() };
      };
      const commit = (type, token) => call('admin', 'POST', `/api/imports/${type}/commit`, { token, password: ACCOUNTS.admin[1] });
      const exported = async () => String((await get('admin', '/api/imports/org-units/export?format=csv')).data).replace(/^﻿/, '');
      const columns = async () => (await get('admin', '/api/imports/types')).data.types.find((t) => t.key === 'org-units').columns;
      const units = async () => (await get('admin', '/api/admin/org-units')).data.units;
      const nameColumns = async () => (await columns()).filter((c) => /^name_/.test(c.key)).map((c) => [c.key, c.required]);
      try {
        assert.deepEqual(await nameColumns(), [['name_en', true], ['name_th', false]]);
        let root = (await units()).find((u) => u.kind === 'university');
        const rootLine = root ? '' : 'lp-uni,university,,มหาวิทยาลัยทดสอบ\n';

        assert.equal((await save(['th'], 'th')).status, 200);
        assert.deepEqual(await nameColumns(), [['name_th', true]], 'Thai only: no English column, Thai is required');
        const template = String((await get('admin', '/api/imports/org-units/template?format=csv')).data).replace(/^﻿/, '');
        assert.doesNotMatch(template.split(/\r?\n/)[0], /name_en/);
        const parent = root ? root.code : 'lp-uni';
        const thaiFile = `code,kind,parent_code,name_th\n${rootLine}lp-campus,campus,${parent},วิทยาเขตทดสอบ\n`;
        const p = await upload('org-units', thaiFile);
        assert.equal(p.status, 200, JSON.stringify(p.data));
        assert.equal(p.data.headerErrors, false, 'name_en is not asked for while English is off');
        assert.equal(p.data.invalid, 0, JSON.stringify(p.data.errors));
        assert.deepEqual(p.data.columns.filter((c) => c.startsWith('name_')), ['name_th']);
        assert.equal((await commit('org-units', p.data.token)).status, 200);
        const empty = await upload('org-units', `code,kind,parent_code,name_th\nlp-campus2,campus,${parent},\n`);
        assert.deepEqual(empty.data.errors.map((e) => [e.column, e.code]), [['name_th', 'required']]);
        const noThai = await upload('org-units', `code,kind,parent_code,name_en\nlp-campus2,campus,${parent},Campus\n`);
        assert.ok(noThai.data.headerErrors && noThai.data.errors.some((e) => e.column === 'name_th' && e.code === 'missing_column'));
        root = (await units()).find((u) => u.kind === 'university');
        const refused = await call('admin', 'POST', '/api/admin/org-units', { kind: 'campus', parentId: root.id, code: 'lp-en-only', name: { en: 'English only' } });
        assert.equal(refused.status, 400);
        assert.equal(refused.data.fields.name, 'required', 'with English off the server asks for the default language (Thai)');
        const staffThai = await call('staff', 'POST', '/api/staff/announcements', { titleEn: 'English only' });
        assert.equal(staffThai.status, 400);

        assert.equal((await save(['en'], 'en')).status, 200);
        assert.deepEqual(await nameColumns(), [['name_en', true]], 'English only: no Thai column');
        const named = await upload('org-units', `code,kind,parent_code,name_en\nlp-campus,campus,${parent},Test Campus\n`);
        assert.equal(named.data.invalid, 0, JSON.stringify(named.data.errors));
        assert.equal((await commit('org-units', named.data.token)).data.updated, 1);
        const campus = (await units()).find((u) => u.code === 'lp-campus');
        assert.deepEqual(campus.name, { en: 'Test Campus', th: 'วิทยาเขตทดสอบ' }, 'the Thai name stays while Thai is off');
        const file = await exported();
        assert.doesNotMatch(file.split(/\r?\n/)[0], /name_th/);
        assert.match(file.split(/\r?\n/)[0], /name_en/);
        const again = await upload('org-units', file);
        assert.equal(again.data.invalid, 0, JSON.stringify(again.data.errors));
        assert.equal(again.data.ready, 0, 'the export imports back with nothing to change');
        assert.equal(again.data.unchanged, again.data.total);
        const old = await upload('org-units', `code,kind,parent_code,name_en,name_th\nlp-campus,campus,${parent},Test Campus,ชื่อใหม่\n`);
        assert.equal(old.data.headerErrors, false, 'an older file with the Thai column still imports');
        assert.equal(old.data.unchanged, 1, 'the Thai column is left alone while Thai is off');
        assert.equal((await call('staff', 'POST', '/api/staff/announcements', { titleTh: 'ไทยอย่างเดียว' })).status, 400);
        assert.equal((await call('staff', 'POST', '/api/staff/announcements', { titleEn: 'English notice' })).status, 201);

        const site = await call('admin', 'POST', '/api/site/faculties', { code: 'lp-site', kind: 'faculty', faculty: { th: 'คณะทดสอบ' } });
        assert.equal(site.status, 400);
        assert.equal(site.data.fields['faculty.en'], 'required', 'English only: a faculty website needs its English name');

        assert.equal((await save(['en', 'th'], 'en')).status, 200);
        const both = (await exported()).split(/\r?\n/)[0];
        assert.match(both, /name_en/);
        assert.match(both, /name_th/);
        assert.equal((await call('admin', 'POST', '/api/admin/org-units', { kind: 'campus', parentId: root.id, code: 'lp-th-only', name: { th: 'ไทยเท่านั้น' } })).data.fields.name, 'required');
      } finally {
        await save(['en', 'th'], 'en');
      }
    });
  } finally {
    server.kill();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function demoChecks({ check, root }) {
  for (const only of ['en', 'th']) {
    const off = only === 'en' ? 'th' : 'en';
    await check(`languages (demo): with only ${only} on, the demo banner, /site-mode and the try buttons never show ${off}`, async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-languages-demo-'));
      const privateDir = path.join(tmp, 'private');
      fs.mkdirSync(privateDir, { recursive: true });
      useSampleConfig(privateDir);
      fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({ languages: { enabled: [only], default: only } }));
      fs.writeFileSync(path.join(privateDir, 'site-mode.json'), JSON.stringify({ mode: 'demo' }));
      const dbFile = path.join(tmp, 'data', 'db.json');
      fs.mkdirSync(path.dirname(dbFile), { recursive: true });
      await require('../../server/db/adapters/json')({ file: dbFile, seed: SAMPLE_SEED }, { root });
      const port = await testPort();
      const server = spawn(process.execPath, ['server/index.js'], {
        cwd: root,
        env: {
          ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1', SCX_JSON_FILE: dbFile, SCX_PRIVATE_DIR: privateDir,
          SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(tmp, 'files'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_BACKUP_DIR: path.join(tmp, 'backups'),
          SCX_SITE_MODE_LOCK: '', SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let log = '';
      server.stdout.on('data', (d) => { log += d; });
      server.stderr.on('data', (d) => { log += d; });
      const closed = new Promise((resolve) => server.once('close', resolve));
      try {
        await waitForServer(server, port, () => log, { tries: 3000 });
        const base = `http://127.0.0.1:${port}`;
        const branding = await (await fetch(`${base}/api/branding`)).json();
        assert.equal(branding.siteMode, 'demo', log.slice(-1500));
        assert.deepEqual(branding.languages.enabled, [only]);
        assert.ok(branding.demoTry.length > 0, 'the try buttons are offered');
        const words = (code) => JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${code}.json`), 'utf8'));
        for (const url of ['/login', '/site-mode', '/no-such-page']) {
          const html = await (await fetch(`${base}${url}?lang=${off}`, { headers: { Accept: 'text/html', Cookie: `scx_lang=${off}` } })).text();
          assert.match(html, new RegExp(`<html[^>]* lang="${only}"`), url);
          assert.ok(html.includes(words(only)['sitemode.banner']), `${url}: the banner`);
          assert.ok(!html.includes(words(off)['sitemode.banner']), `${url}: no banner in ${off}`);
          if (url !== '/no-such-page') assert.ok(html.includes(`data-langs="${only}"`), `${url}: the buttons and labels get one language`);
          if (url === '/login' && only === 'en') assert.doesNotMatch(/<meta name="description" content="([^"]*)"/.exec(html)[1], /[\u0E01-\u0E5B]/);
        }
      } finally {
        server.kill();
        await closed;
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });
  }
}

async function languageChecks({ check, root }) {
  await unitChecks({ check, root });
  await serverChecks({ check, root });
  await demoChecks({ check, root });
}

module.exports = { languageChecks };
