// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const flat = (list) => list.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== '');

function node(tag, props, ...children) {
  const el = {
    tag, props: props || {}, kids: flat(children), hidden: false, dataset: {}, value: '', checked: Boolean(props && props.checked), listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    append(...more) { this.kids.push(...flat(more)); },
    replaceChildren(...more) { this.kids = flat(more); },
    setAttribute(k, v) { this.props[k] = v; },
    removeAttribute(k) { delete this.props[k]; },
    querySelector() { return node('button'); },
  };
  if (props && props.value !== undefined) el.value = props.value;
  return el;
}

const all = (el) => (typeof el === 'string' ? [] : [el, ...el.kids.flatMap(all)]);
const words = (el) => (typeof el === 'string' ? el : el.kids.map(words).join(' '));

function load(pub, file, stubs, names) {
  const src = fs.readFileSync(path.join(pub, 'js', 'pages', file), 'utf8').replace(/^import [^;]*;$/gm, '').replace(/^export /gm, '');
  const known = names.map((n) => `${n}: typeof ${n} === 'undefined' ? undefined : ${n}`).join(', ');
  return new Function(...Object.keys(stubs), `'use strict';\n${src}\nreturn { ${known} };`)(...Object.values(stubs));
}

const base = {
  h: node,
  t: (key, vars) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
  pick: (v) => (v && v.th) || '',
  icon: () => node('svg'),
};

async function uiPolishAChecks({ check, root }) {
  const pub = path.join(root, 'public');
  const css = (...parts) => fs.readFileSync(path.join(pub, 'css', ...parts), 'utf8');
  const js = (...parts) => fs.readFileSync(path.join(pub, 'js', ...parts), 'utf8');
  const view = (name) => fs.readFileSync(path.join(root, 'views', name), 'utf8');
  const dict = (lang) => JSON.parse(fs.readFileSync(path.join(pub, 'i18n', `${lang}.json`), 'utf8'));

  await check('ui-a: a returned, refused or cancelled case whose result is still being carried out is not called approved in the inbox', () => {
    for (const [lang, word] of [['th', /อนุมัติแล้ว/], ['en', /approved/i]]) {
      const d = dict(lang);
      for (const key of ['pending', 'waiting', 'waitingUntil', 'stuck']) assert.doesNotMatch(d[`approvals.effect.${key}`], word, `${lang} ${key}`);
      assert.match(d['approvals.effect.waitingUntil'], /\{until\}/);
    }
  });

  await check('ui-a: my courses shows a credit total only when every enrolled course has a known number of credits', async () => {
    const { creditsKnown, creditsText } = load(pub, 'academics-courses.js', base, ['creditsKnown', 'creditsText']);
    const total = async (...courses) => {
      const box = node('div');
      const enrolled = courses.map((c, i) => ({ status: 'enrolled', section: String(i), teachers: [], schedule: [], course: { code: `C${i}`, name: { th: 'ก' }, ...c } }));
      const { setUpMine } = load(pub, 'academics-mine.js', {
        ...base, creditsKnown, creditsText,
        api: async () => ({ termId: '2569-2', terms: [{ id: '2569-2' }], teaching: [], enrolled }),
        list: () => node('ul'), rowCard: (x) => node('li', {}, x.title), termLabel: () => 'term', termOptions: () => [], field: node, scheduleLines: () => [], peopleText: () => '',
        emptyState: node, errorState: (retry, err) => { throw err; }, skeletons: () => [], sectionRow: node, openRoster: () => {},
      }, ['setUpMine']);
      setUpMine(box);
      await new Promise((resolve) => { setImmediate(resolve); });
      assert.match(words(box), /C0/);
      return (/totalCredits (\{[^}]*\})/.exec(words(box)) || [])[1] || null;
    };
    assert.equal(await total({ credits: 0, creditPattern: '' }, { credits: 0, creditPattern: '' }), null);
    assert.equal(await total({ credits: 3, creditPattern: '3(3-0-6)' }, { credits: 0, creditPattern: '' }), null);
    assert.equal(await total({ credits: 3, creditPattern: '' }, { credits: 0, creditPattern: '0(0-2-1)' }), '{"n":3}');
  });

  await check('ui-a: registration results and the grade try-out show a dash, not 0, for a course without a known number of credits', async () => {
    const { setUpResults } = load(pub, 'registration-results.js', { ...base, getLang: () => 'th', actionText: String }, ['setUpResults']);
    const cells = async (rows, totalCredits) => {
      const box = node('div');
      await setUpResults({ state: { termId: '2569-2', data: { enrolled: rows, totalCredits } } })(box);
      const td = all(box).filter((x) => x.tag === 'td');
      return [td.filter((x) => x.props['data-label'] === 'registration.col.credits').map(words), words(all(box).find((x) => x.tag === 'tfoot').kids[0].kids[1])];
    };
    const row = (credits, creditPattern = '') => ({ status: 'enrolled', courseCode: 'C', courseName: {}, studyType: 'GD', section: '1', credits, creditPattern });
    assert.deepEqual(await cells([row(0), row(3)], 3), [['-', '3'], '-']);
    assert.deepEqual(await cells([row(3, '3-0-6'), row(0, '0-2-1')], 3), [['3 (3-0-6)', '0 (0-2-1)'], '3']);
    assert.match(js('pages', 'grades-whatif.js'), /Number\(c\.credits\) > 0 \? creditText\(c\.credits\) : '–'/);
  });

  await check('ui-a: the activities page says so when there is nothing on it for this person', async () => {
    const open = async (activities) => {
      const parts = new Map();
      const $ = (sel) => { if (!parts.has(sel)) parts.set(sel, node('div', { sel })); return parts.get(sel); };
      const calls = [];
      let run = null;
      load(pub, 'activities.js', {
        ...base, $, api: async () => { throw new Error('not here'); }, start: (fn) => { run = fn; }, boot: async () => ({ me: { activities } }), location: { search: '' },
        toast() {}, tell() {}, confirmBox() {}, enc: String, newKey: String, acError: String, sessionText: String, categoryName: String, statusBadge: node, pager: node,
        showCode() { calls.push('code'); }, showHours() { calls.push('hours'); }, showClaims() { calls.push('claims'); }, emptyState: node, nothingHere: () => node('div', { class: 'empty' }),
      }, []);
      await run();
      return [all($('.ac-page')).some((x) => x.props.class === 'empty'), calls];
    };
    assert.deepEqual(await open({}), [true, []]);
    assert.deepEqual(await open({ claims: true }), [false, ['claims']]);
    assert.deepEqual(await open({ join: true }), [false, ['code']]);
  });

  await check('ui-a: the request for special help asks for extra minutes and other details only when they are ticked', async () => {
    let run = null;
    let mine = null;
    const box = node('div');
    load(pub, 'assistance.js', {
      ...base, $: () => node('div'), start: (fn) => { run = fn; }, boot: async () => ({ me: { assist: { own: true } } }), location: { search: '' }, window: { addEventListener() {} },
      api: async (url) => (url.endsWith('/views') ? { items: [] } : { needs: ['extra_time', 'other'], requests: [] }), uploadFile() {}, formatDate: String, formatDateTime: String, errorText: String,
      withProof() {}, setUpTabs: (p, page, tabs, views) => { mine = views.mine; return async () => {}; }, table: node, field: (label, input) => node('div', { label }, input), caseLink: node, failed() {}, say() {}, markRefused() {},
    }, []);
    await run();
    await mine(box);
    const field = (label) => all(box).find((x) => x.props.label === label);
    const tick = (value) => all(box).find((x) => x.props.type === 'checkbox' && x.props.value === value);
    assert.deepEqual([field('assist.extraMinutes').hidden, field('assist.otherDetail').hidden], [true, true]);
    tick('extra_time').checked = true;
    tick('extra_time').listeners.change();
    assert.deepEqual([field('assist.extraMinutes').hidden, field('assist.otherDetail').hidden], [false, true]);
  });

  await check('ui-a: tick boxes on the leave, special help and problem report forms line up with their words and are big enough to see', () => {
    for (const [file, sel] of [['absences.css', '.ab-check'], ['assistance.css', '.as-check'], ['issues.css', '.iss-check']]) {
      const src = css('pages', file);
      assert.ok(src.includes(`${sel} input`) && /input \{ width: 1\.125rem; height: 1\.125rem;/.test(src), file);
      assert.match(src, new RegExp(`^\\${sel} \\{[^}]*align-items: center;[^}]*min-height: 2\\.75rem`, 'm'), file);
    }
    assert.match(js('pages', 'absences.js'), /h\('label', \{ class: 'ab-check' \}, share, h\('span', \{\}, t\('absences\.share'\)\)\)/);
  });

  await check('ui-a: filter boxes fill the width of a phone and searching is not the main button of the page', () => {
    for (const [file, sel] of [['activities.css', '.ac-bar'], ['assignments.css', '.asg-bar'], ['class-timetable.css', '.ct-head'], ['bookings.css', '.bk-bar'], ['absences.css', '.ab-bar'], ['assistance.css', '.as-bar']]) {
      const src = css('pages', file);
      assert.match(src.slice(src.search(/@media (screen and )?\(max-width: 45em\)/)), new RegExp(`\\${sel} \\.field \\{ flex-basis: 100%; max-width: none; \\}`), file);
    }
    for (const [name, key] of [['activities.html', 'activities.searchButton'], ['bookings.html', 'bookings.searchButton']]) assert.ok(view(name).includes(`class="btn btn--outline" data-i18n="${key}"`), name);
  });

  await check('ui-a: the exam timetable reads as a list on a phone with the exam days in view, and the timetable hides its pickers when there is no semester', () => {
    const page = js('pages', 'class-timetable-exams.js');
    for (const k of ['section', 'midterm', 'final']) assert.ok(page.includes(`'data-label': t('exams.col.${k}')`), k);
    assert.match(css('pages', 'class-timetable.css'), /@media screen and \(max-width: 45em\) \{[^@]*\.ct-exam__table tr \{ display: grid; grid-template-columns: minmax\(0, 1fr\)/);
    assert.match(js('pages', 'class-timetable.js'), /\$\('\.ct-head'\)\.hidden = !view\.terms\.length;/);
  });

  await check('ui-a: small spacing and alignment on the student and public pages', () => {
    assert.match(css('components', 'request-parts.css'), /\.form-fill-wrap \{ display: grid;[^}]*gap: \.875rem/);
    assert.match(css('pages', 'grades.css'), /@media \(max-width: 40em\) \{[^@]*\.gp-sum__caption \{ display: block; \}/);
    assert.match(js('pages', 'status.js'), /last\.push\(cancel\);\n {2}\}\n {2}if \(last\.length\) details\.append\(h\('div', \{ class: 'status-card__end' \}, last\)\);[^]*?\n {4}toggle,\n {4}details,\n {2}\);/, 'cancelling is at the end of the details');
    assert.match(css('pages', 'fees.css'), /\.fee-table :is\(th, td\)\.fee-num \{ text-align: end; \}/);
    assert.match(css('pages', 'fees.css'), /\.fee-sums \{ grid-template-columns: minmax\(0, 1fr\) auto;/);
    assert.match(css('pages', 'site-public.css'), /\.st-foot__contact li:has\(a\) \.icon \{ margin-top: \.8125rem; \}/);
    assert.match(css('pages', 'site-contact.css'), /^\.ct-choices \.ct-label \{ margin-bottom: \.5rem; \}/m);
    assert.match(css('pages', 'apply.css'), /\.ap-facts dd \+ dt \{ margin-top: 0\.625rem; \}/);
    assert.match(js('pages', 'apply.js'), /ap-card--open[^]*?icon\('chevron-right'\)/);
    assert.match(css('pages', 'registration.css'), /\.rg-term__chip\[aria-pressed="true"\] \{ background: var\(--c-info-bg\); border-color: var\(--c-primary\); color: var\(--c-primary-strong\);/);
    assert.match(dict('th')['error.code.no_curriculum'], /งานทะเบียน/);
    assert.match(dict('en')['error.code.no_curriculum'], /registrar/);
  });
}

module.exports = { uiPolishAChecks };
