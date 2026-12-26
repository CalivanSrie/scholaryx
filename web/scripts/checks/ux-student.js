'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const read = (root, ...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const js = (root, file) => read(root, 'public', 'js', file);
const css = (root, file) => read(root, 'public', 'css', file);

function jsFiles(root) {
  const out = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.js') && out.push(path.join(dir, d.name))));
  walk(path.join(root, 'public', 'js'));
  return out;
}

const exportsOf = (file) => new Set([...fs.readFileSync(file, 'utf8').matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));

function missingImports(root) {
  const out = [];
  for (const file of jsFiles(root)) {
    const src = fs.readFileSync(file, 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\.\.\./g, ' ').replace(/\/\/.*$/gm, '');
    const imported = new Set();
    const targets = [];
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'(\.{1,2}\/[^']+)'/g)) {
      m[1].split(',').forEach((x) => { const n = x.trim().split(/\s+as\s+/).pop().trim(); if (n) imported.add(n); });
      targets.push(path.resolve(path.dirname(file), m[2]));
    }
    const local = new Set([...code.matchAll(/(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
    for (const m of code.matchAll(/\(([^()]*)\)\s*(?:=>|\{)/g)) for (const id of m[1].matchAll(/[A-Za-z_$][\w$]*/g)) local.add(id[0]);
    for (const target of targets) {
      if (!fs.existsSync(target)) continue;
      for (const name of exportsOf(target)) {
        if (imported.has(name) || local.has(name)) continue;
        if (new RegExp(`(?<![\\w$.'"])${name.replace(/\$/g, '\\$')}\\s*\\(`).test(code)) out.push(`${path.relative(root, file)}: ${name} (exported by ${path.relative(root, target)})`);
      }
    }
  }
  return out;
}

const STUDENT_VIEWS = ['home', 'hub', 'request', 'status', 'record', 'grades', 'registration', 'class-timetable', 'teaching-timetables', 'academics', 'attendance', 'attend', 'assignments', 'evaluation', 'feedback', 'absences', 'assistance', 'graduation', 'standing', 'competency', 'credit-transfer', 'thesis', 'integrity', 'advisor', 'scholarships', 'activities', 'internships', 'bookings', 'fees', 'issues', 'announcements', 'calendar-links', 'privacy', 'sign-ins', 'profile', 'inbox', 'access-log', 'apply'];

function studentModules(root) {
  const seen = new Set();
  const visit = (file) => {
    const full = path.join(root, 'public', 'js', 'pages', file);
    if (seen.has(file) || !fs.existsSync(full)) return;
    seen.add(file);
    for (const m of fs.readFileSync(full, 'utf8').matchAll(/(?:from |import\()'\.\/([a-z0-9-]+\.js)'/g)) visit(m[1]);
  };
  for (const v of STUDENT_VIEWS) {
    const html = read(root, 'views', `${v}.html`);
    for (const m of html.matchAll(/lazy\.js\?page=([a-z0-9-]+)/g)) visit(`${m[1]}.js`);
  }
  return [...seen].sort();
}

function closing(src, at, open, close) {
  let depth = 0;
  for (let i = at; i < src.length; i += 1) {
    if (src[i] === open) depth += 1;
    else if (src[i] === close && --depth === 0) return i;
  }
  return src.length;
}

function topLevelArgs(text) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if ('([{'.includes(ch)) depth += 1;
    if (')]}'.includes(ch)) depth -= 1;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((a) => a.trim()).filter(Boolean);
}

function nullChildren(root, files) {
  const out = [];
  for (const file of files) {
    const src = js(root, `pages/${file}`);
    const nullable = new Set();
    for (const m of src.matchAll(/function\s+([\w$]+)\s*\([^)]*\)\s*\{/g)) {
      const start = m.index + m[0].length - 1;
      if (/return null;/.test(src.slice(start, closing(src, start, '{', '}') + 1))) nullable.add(m[1]);
    }
    for (const m of src.matchAll(/\.replaceChildren\(/g)) {
      const start = m.index + m[0].length - 1;
      for (const arg of topLevelArgs(src.slice(start + 1, closing(src, start, '(', ')')))) {
        const call = /^(?:await\s+)?([\w$]+)\(/.exec(arg);
        if (call && nullable.has(call[1])) out.push(`${file}: ${call[1]}()`);
      }
    }
  }
  return out;
}

function busyToggles(root, files) {
  const out = [];
  for (const file of files.filter((f) => !f.endsWith('-office.js'))) {
    const lines = js(root, `pages/${file}`).split('\n');
    lines.forEach((line, i) => {
      const on = /([\w$]+)\.disabled = true;/.exec(line);
      if (!on || /type: 'file'/.test(lines.slice(Math.max(0, i - 6), i).join('\n'))) return;
      const later = lines.slice(i + 1, i + 30).join('\n');
      if (later.includes(`${on[1]}.disabled = false;`)) out.push(`${file}:${i + 1} ${on[1]}`);
    });
  }
  return out;
}

async function uxStudentChecks({ check, root }) {
  await check('ux-student: the student record page opens (every helper a module calls from a file it imports is imported)', () => {
    assert.deepEqual(missingImports(root), []);
  });

  await check('ux-student: no student page prints the word "null" where a part of the page is left out', () => {
    const files = studentModules(root);
    assert.ok(files.includes('registration-cart.js') && files.length > 40, 'the student page modules are found');
    assert.deepEqual(nullChildren(root, files), []);
  });

  await check('ux-student: buttons on the student pages show they are busy (aria-busy) while sending, instead of switching off and losing keyboard focus', () => {
    assert.deepEqual(busyToggles(root, studentModules(root)), []);
    const forms = { 'absences.js': 1, 'assistance.js': 1, 'attendance-common.js': 1, 'advisor.js': 1 };
    for (const [file, n] of Object.entries(forms)) {
      const src = js(root, `pages/${file}`);
      assert.ok((src.match(/submit\.setAttribute\('aria-busy', 'true'\);/g) || []).length >= n, `${file} marks its send button busy`);
      assert.match(src, /finally \{\n\s*submit\.removeAttribute\('aria-busy'\);/, `${file} clears it afterwards`);
    }
  });

  await check('ux-student: a refused leave, assistance or thesis form says some fields are not valid and outlines them, instead of "try again"', () => {
    for (const lang of ['th', 'en']) {
      const dict = JSON.parse(read(root, 'public', 'i18n', `${lang}.json`));
      assert.ok(dict['error.code.invalid_fields'], `${lang}.json error.code.invalid_fields`);
    }
    const refusals = js(root, 'core/field-errors.js');
    assert.match(refusals, /export function showRefusal\(/);
    assert.match(refusals, /function mark\([^]*?setAttribute\('aria-invalid', 'true'\)/);
    for (const file of ['absences.js', 'assistance.js', 'thesis.js']) assert.match(js(root, `pages/${file}`), /showRefusal\(\{ inputs(: \{[^}]+\})?, err, box: \w+ \}\);/, file);
  });

  await check('ux-student: applicant pages carry the fixed credit line, and pressing Enter in the code box signs in instead of sending a new code', () => {
    assert.match(read(root, 'views', 'apply.html'), /<p class="auth__powered">Scholaryx · Powered by <strong>ArkadianHaus<\/strong><\/p>\n  <\/main>/);
    const src = js(root, 'pages/apply.js');
    const at = src.indexOf("box.addEventListener('submit'");
    assert.ok(at > 0);
    const handler = src.slice(at, src.indexOf("api('/apply/code'", at));
    assert.match(handler, /if \(!step2\.hidden\) \{[^}]*signIn\(\)/, 'the code step submits the code');
    assert.match(handler, /email\.setAttribute\('aria-invalid', 'true'\);/, 'a bad email is outlined');
    assert.match(src, /enter\.addEventListener\('click', signIn\);/);
  });

  await check('ux-student: sending a request with nothing filled in shows the missing phone and the missing file together', () => {
    const dialog = js(root, 'components/file-dialog.js');
    const at = dialog.indexOf("addEventListener('submit'");
    const handler = dialog.slice(at, dialog.indexOf('setBusy(true);', at));
    assert.match(handler, /const ready = precheck \? precheck\(\) : true;[^]*const problem =/, 'the fields are checked before the file');
    assert.match(handler, /if \(problem \|\| !ready\) return;/);
    assert.match(js(root, 'components/request-action.js'), /precheck: \(\) => \[Boolean\(contactPart\.read\(\)\)/);
  });

  await check('ux-student: changing the password outlines and focuses the field that was refused (wrong current, too short, not matching)', () => {
    const src = js(root, 'components/password-form.js');
    assert.match(src, /const show = \(text, input = null\) => \{[^]*?setAttribute\('aria-invalid', 'true'\)[^]*?input\.focus\(\);/);
    assert.match(src, /show\(t\('password\.error\.mismatch'\), again\)/);
    assert.match(src, /show\(t\('password\.error\.wrong'\), current\)/);
    assert.match(src, /password\.error\.too_short', \{ n: MIN \}\), next\)/);
  });

  await check('ux-student: a choice list built by the record pages always shows a chosen option (thesis type is not blank)', () => {
    const src = js(root, 'pages/registry-ui.js');
    const start = src.indexOf('export function select(');
    const body = src.slice(start, src.indexOf('\n}\n', start));
    assert.ok(start >= 0);
    assert.match(body, /if \(options\.some\(\(o\) => String\(o\.value\) === String\(value\)\)\) el\.value = value;/);
  });

  await check('ux-student: the special-assistance consent box sits beside its sentence', () => {
    assert.match(js(root, 'pages/assistance.js'), /h\('label', \{ class: 'as-consent' \}, consent, h\('span', \{\}, t\('assist\.consent'\)\)\)/);
    const rule = /\.as-consent \{([^}]*)\}/.exec(css(root, 'pages/assistance.css'));
    assert.ok(rule, '.as-consent is styled');
    assert.match(rule[1], /display: flex;/);
    assert.doesNotMatch(rule[1], /flex-wrap: wrap/);
  });

  await check('ux-student: thesis, credit transfer, integrity and the timetables keep the same space under the page header as other pages', () => {
    for (const [file, sel] of [['pages/registry-ui.css', '.rg-page'], ['pages/class-timetable.css', '.ct-page'], ['pages/teaching-timetables.css', '.tt-page']]) {
      const rule = new RegExp(`^\\${sel} \\{([^}]*)\\}`, 'm').exec(css(root, file));
      assert.ok(rule, `${file} ${sel}`);
      assert.match(rule[1], /padding-block: 1rem/, `${file} ${sel}`);
    }
  });

  await check('ux-student: the term lists on the timetable and assignments pages are wide enough to show the whole term name on phones', () => {
    for (const [file, sel] of [['pages/class-timetable.css', '.ct-head .field'], ['pages/assignments.css', '.asg-bar .field']]) {
      const rule = new RegExp(`^${sel.replace(/\./g, '\\.')} \\{([^}]*)\\}`, 'm').exec(css(root, file));
      assert.ok(rule, `${file} ${sel}`);
      const basis = /flex: 1 1 ([\d.]+)rem/.exec(rule[1]);
      assert.ok(basis && Number(basis[1]) >= 12, `${file} ${sel} grows from 12rem`);
    }
  });

  await check('ux-student: table cells break Thai and course codes between words, not inside them, and the exam timetable uses the shared table', () => {
    const shared = css(root, 'components/table.css');
    assert.match(shared, /\.data-table th, \.data-table td \{[^}]*overflow-wrap: break-word;/);
    assert.doesNotMatch(shared, /overflow-wrap: anywhere/);
    assert.match(js(root, 'pages/class-timetable-exams.js'), /class: 'table-scroll ct-exam__scroll'[^]*?class: 'data-table ct-exam__table'/);
    const view = read(root, 'views', 'class-timetable.html');
    assert.ok(view.indexOf('/css/components/table.css') > 0 && view.indexOf('/css/components/table.css') < view.indexOf('/css/pages/class-timetable.css'));
    assert.doesNotMatch(css(root, 'pages/class-timetable.css'), /\.ct-exam__table th, \.ct-exam__table td \{[^}]*border-bottom/);
    for (const [file, sel] of [['pages/sign-ins.css', '.signins__table th, .signins__table td']]) {
      const rule = css(root, file).split('\n').find((l) => l.startsWith(`${sel} {`));
      assert.ok(rule, `${file} ${sel}`);
      assert.match(rule, /overflow-wrap: break-word;/, `${file} ${sel}`);
    }
    assert.match(js(root, 'pages/privacy-views.js'), /class: 'data-table pv-table'/);
    assert.match(js(root, 'pages/registry-ui.js'), /class: 'table-scroll rg-wrap', tabindex: '0' \},\s*h\('table', \{ class: 'data-table rg-table' \}/);
    for (const file of ['pages/privacy.css', 'pages/registry-ui.css', 'pages/registration.css']) assert.doesNotMatch(css(root, file), /-table[^{]*\{[^}]*overflow-wrap: anywhere/, file);
  });
}

module.exports = { uxStudentChecks, missingImports };
