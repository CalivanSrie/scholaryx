'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { cssRules } = require('./a11y');

const read = (root, ...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const NARROWEST = 10.75;

function remOf(value) {
  const m = String(value).trim().match(/^([\d.]+)(px|rem|em)$/);
  if (!m) return null;
  return m[2] === 'px' ? Number(m[1]) / 16 : Number(m[1]);
}

async function hardeningA11yChecks({ check, root }) {
  const views = path.join(root, 'views');
  const viewFiles = fs.readdirSync(views).filter((f) => f.endsWith('.html'));
  const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
  const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));

  await check('a11y 12z (1.4.10): no grid column has a fixed minimum wider than a 1024 px screen at 500% leaves (repeat with min(100%, …))', async () => {
    const bad = [];
    for (const r of cssRules(root)) {
      const cols = r.decl['grid-template-columns'];
      if (!cols || !/repeat\(auto-(fit|fill)/.test(cols)) continue;
      for (const m of cols.matchAll(/minmax\(\s*([\d.]+(?:px|rem|em))\s*,/g)) {
        const rem = remOf(m[1]);
        if (rem !== null && rem > NARROWEST) bad.push(`${r.file}: ${r.selector} minmax(${m[1]}, …)`);
      }
    }
    assert.deepEqual(bad, []);
  });

  await check('a11y 12z (1.4.10): the admin page (security and front-page tabs) and the notifications window fit a 205 px window (one shrinkable column, long words wrap)', async () => {
    const rules = cssRules(root);
    const find = (file, selector) => rules.filter((r) => r.file === path.join('pages', file) && r.selector === selector);
    const cols = (file, selector) => find(file, selector).map((r) => r.decl['grid-template-columns']).filter(Boolean);
    assert.ok(cols('admin.css', '.admin').includes('minmax(0, 1fr)'), '.admin keeps one column that can shrink');
    const shrinkable = /^(?:minmax\(0, 1fr\)|repeat\(auto-fit, minmax\(min\(100%, [\d.]+rem\), 1fr\)\))$/;
    assert.ok(cols('admin.css', '.status-row').length > 0, 'the status row sets its columns');
    assert.ok(cols('admin.css', '.status-row').every((c) => shrinkable.test(c)), 'the status row is one column on narrow windows and its columns can shrink (minmax(0, 1fr), or auto-fit columns no wider than the row)');
    assert.ok(find('admin.css', '.status-pill').some((r) => r.decl['overflow-wrap'] === 'anywhere' && r.decl['min-width'] === '0'));
    assert.ok(cols('admin-landing.css', '.landing__buttons').includes('minmax(0, 1fr)'));
    assert.ok(cols('admin-landing.css', '.landing__button').includes('minmax(0, 1fr)'));
    assert.ok(find('admin-landing.css', '.landing__button-head').some((r) => r.decl['flex-wrap'] === 'wrap'), 'the show-button switch drops under the button name');
    const notices = rules.find((r) => r.file === path.join('base', 'shell.css') && r.selector === '.notices__head');
    assert.equal(notices.decl['flex-wrap'], 'wrap', 'the notifications title and its Close button stack inside a 205 px window');
    const intro = rules.find((r) => r.file === path.join('components', 'card.css') && r.selector === '.card__intro');
    assert.equal(intro.decl['overflow-wrap'], 'anywhere', 'card intros with long setting names wrap');
  });

  await check('a11y 12z (1.4.12): the sign-ins page keeps its text inside the page with wider letter and word spacing', async () => {
    const r = cssRules(root).find((x) => x.file === path.join('pages', 'sign-ins.css') && x.selector === '.signins');
    assert.equal(r.decl['overflow-x'], 'clip');
    assert.equal(r.decl['grid-template-columns'], 'minmax(0, 1fr)', 'the clipped grid cannot grow past the window');
  });

  await check('a11y 12z (2.4.11): a focused control is never hidden behind the phone tab bar or a sticky bar at the bottom or top', async () => {
    const rules = cssRules(root);
    const shell = rules.filter((r) => r.file === path.join('base', 'shell.css'));
    const html = shell.find((r) => r.selector === 'html' && r.decl['scroll-padding-bottom'] && /var\(--tabbar-h\)/.test(r.decl['scroll-padding-bottom']));
    assert.ok(html, 'scrolling to a focused control leaves room for the tab bar');
    assert.match(html.decl['scroll-padding-bottom'], /var\(--foot-bar\)/);
    const has = shell.filter((r) => /^html:has\(/.test(r.selector) && r.decl['--foot-bar']);
    assert.ok(has.length >= 2, 'phone and desktop both make room for bottom bars');
    const listed = has[0].selector;
    const bottomBars = rules.filter((r) => /sticky|fixed/.test(r.decl.position || '') && /var\(--tabbar-h\)/.test(r.decl.bottom || '') && !/toast-region/.test(r.selector));
    const missing = [];
    for (const r of bottomBars) {
      const cls = r.selector.split(/[\s,]+/).pop();
      if (!listed.includes(cls)) missing.push(`${r.file}: ${r.selector}`);
    }
    for (const r of rules.filter((x) => x.decl.position === 'sticky' && !x.decl.bottom && x.selector.startsWith('.systems'))) {
      if (!listed.includes(r.selector.split(' ').pop())) missing.push(`${r.file}: ${r.selector}`);
    }
    assert.deepEqual(missing, [], 'every sticky bar at the bottom is listed');
    assert.ok(shell.some((r) => r.selector === 'html:has(.bulk:not([hidden]))' && r.decl['scroll-padding-top']), 'the staff selection bar at the top leaves room too');
    assert.ok(rules.some((r) => r.file === path.join('pages', 'site-public.css') && r.selector === 'html:has(.fc-nav)' && r.decl['scroll-padding-top']), 'the faculty page section bar leaves room too');
  });

  await check('a11y 12z (2.5.7): the photo crop moves with buttons too, not only by dragging; the buttons have English and Thai names', async () => {
    const src = read(root, 'public', 'js', 'components', 'record-photo.js');
    assert.match(src, /const nudge = h\('div', \{ class: 'recphoto__nudge', role: 'group'/);
    assert.match(src, /onclick: \(\) => shift\(dx, dy\)/, 'a click moves the picture like an arrow key');
    assert.match(src, /h\('p', \{ class: 'recphoto__hint', id: `\$\{id\}-move` \}, describe\),\n\s+nudge,/, 'the buttons sit under the hint in both steps');
    for (const key of ['recphoto.moveLeft', 'recphoto.moveUp', 'recphoto.moveDown', 'recphoto.moveRight']) {
      assert.ok(src.includes(`'${key}'`), key);
      assert.ok(String(en[key] || '').trim() && String(th[key] || '').trim(), `${key} has English and Thai words`);
    }
    const css = cssRules(root).find((r) => r.selector === '.recphoto__nudge-btn');
    assert.ok(remOf(css.decl['min-width']) >= 1.5, 'each button is at least 24 px wide');
  });

  await check('a11y 12z (2.5.8): every page with the language switch loads its styles, so EN and TH are at least 24 px', async () => {
    const bad = viewFiles.filter((f) => {
      const html = read(root, 'views', f);
      return /id="lang-switch"/.test(html) && !/href="\/css\/components\/chip\.css"/.test(html);
    });
    assert.deepEqual(bad, []);
  });

  await check('a11y 12z (4.1.2 / 4.1.3): a list that failed to load keeps its list item; the alert is the message inside it', async () => {
    const src = read(root, 'public', 'js', 'components', 'states.js');
    const body = src.slice(src.indexOf('export function errorState'));
    assert.match(body, /return h\('li', \{ class: 'empty' \},\n\s+h\('p', \{ role: 'alert' \}, errorText\(error\)\),/);
    assert.doesNotMatch(body.slice(0, body.indexOf('\n}')), /h\('li', \{[^}]*role:/, 'no role replaces the list item');
    assert.match(read(root, 'public', 'js', 'pages', 'admin-overview.js'), /box\.replaceChildren\(h\('ul', \{\}, errorState\(renderOverview, err\)\)\);/, 'the admin overview puts it in a list');
  });

  await check('a11y 12z (1.3.1): headings do not skip a level (class timetable days, office tab panels)', async () => {
    const grid = read(root, 'public', 'js', 'components', 'week-grid.js');
    assert.match(grid, /h\(`h\$\{level\}`, \{ class: 'wk-list__title' \}, label\)/);
    assert.match(read(root, 'public', 'js', 'pages', 'class-timetable.js'), /board\.replaceChildren\(renderWeekGrid\(\{.*headingLevel: 2 \}\)\);/, 'the class timetable has no h2 above its days');
    const bad = [];
    for (const [file, cls] of [['internships-office-setup.js', 'in-subtitle'], ['feedback-office-settings.js', 'fbo-subtitle'], ['activities-office-setup.js', 'ac-subtitle']]) {
      const src = read(root, 'public', 'js', 'pages', file);
      if (new RegExp(`h\\('h3', \\{ class: '${cls}'`).test(src)) bad.push(file);
    }
    assert.deepEqual(bad, [], 'tab panels without an h2 start at h2');
  });

  await check('a11y 12z (1.3.5): the record field registry names the autocomplete purpose of the personal fields, and both forms get it from there', async () => {
    const F = require('../../server/lib/records/fields');
    const fill = Object.fromEntries(F.registryView().filter((f) => f.fill).map((f) => [f.key, f.fill]));
    assert.deepEqual(
      { th: fill['name.th'], en: fill['name.en'], bday: fill['birth.date'], tel: fill.mobile, email: fill['email.personal'], country: fill['current.country'], line1: fill['current.line1'], line2: fill['registered.line2'], city: fill['current.city'], region: fill['current.region'], postcode: fill['current.postcode'] },
      { th: 'name', en: 'name', bday: 'bday', tel: 'tel', email: 'email', country: 'country', line1: 'address-line1', line2: 'address-line2', city: 'address-level2', region: 'address-level1', postcode: 'postal-code' },
    );
    assert.deepEqual(Object.keys(fill).filter((k) => /^(father|mother|guardian|other)\./.test(k)), [], 'nobody else\'s details are filled from the browser');
    const applicants = require('../../server/lib/admissions/applicants');
    assert.equal(applicants.fieldsView().find((f) => f.key === 'email.personal').fill, 'email', 'the application form gets the purposes too');
    const form = read(root, 'public', 'js', 'pages', 'apply-form.js');
    assert.match(form, /\.\.\.\(f\.fill \? \{ autocomplete: f\.fill \} : \{\}\),\n/, 'text fields use it');
    assert.match(form, /h\('select', \{ id: idOf\(f\.key\), class: 'field__input', \.\.\.\(f\.fill \? \{ autocomplete: f\.fill \} : \{\}\) \}\)/, 'lists (country) use it');
  });

  await check('a11y 12z (3.3.7): the application form starts the personal email from the email the applicant signed in with', async () => {
    const src = read(root, 'public', 'js', 'pages', 'apply-form.js');
    assert.match(src, /if \(!locked && !values\['email\.personal'\] && email\) values\['email\.personal'\] = email;/, 'the email already typed to sign in is not asked again');
    assert.match(src, /const details = detailsPart\(data, lockDetails, email\);/);
    assert.match(read(root, 'public', 'js', 'pages', 'apply.js'), /renderForm\(data, \{ reload: \(\) => formView\(me, id\), email: me\.applicant && me\.applicant\.email \}\)/);
  });

  await check('a11y 12z (3.3.1): a field the application form marks wrong points to the message that says why', async () => {
    const src = read(root, 'public', 'js', 'pages', 'apply-form.js');
    assert.match(src, /error\.id = ERROR_ID;/);
    assert.match(src, /el\.setAttribute\('aria-invalid', 'true'\);\n\s+el\.setAttribute\('aria-describedby', ERROR_ID\);/);
    assert.match(src, /el\.removeAttribute\('aria-describedby'\);/, 'and stops pointing to it once fixed');
  });

  await check('a11y 12z (1.3.5): a student editing their own record gets autocomplete purposes; staff editing someone else get none', async () => {
    const src = read(root, 'public', 'js', 'components', 'record', 'inputs.js');
    assert.match(src, /const fillOf = \(ctx, token\) => \(ctx && ctx\.own && token\) \|\| 'off';/);
    for (const what of ['autocomplete: fillOf(ctx, f.fill),\n    ...(long', "type: 'email', id, autocomplete: fillOf(ctx, f.fill)", "type: 'tel', id, inputmode: 'tel', autocomplete: fillOf(ctx, f.fill && `${f.fill}-national`)", 'autocomplete: fillOf(ctx, byName[name] && byName[name].fill)', 'autocomplete: fillOf(ctx, byName.country && byName.country.fill)', "autocomplete: fillOf(ctx, birth && 'bday-day')", "autocomplete: fillOf(ctx, birth && 'bday-month')", "autocomplete: fillOf(ctx, birth && 'bday-year')"]) {
      assert.ok(src.includes(what), what);
    }
    assert.match(src, /const birth = f\.fill === 'bday' && era === 'CE';/, 'a Buddhist-era year is never filled with a Common-era one');
    assert.doesNotMatch(src, /autocomplete: 'postal-code'/, 'the postcode follows the same rule');
  });

  await check('a11y 12z: the browser checker covers the WCAG 2.2 additions (focus not obscured, autocomplete, paste, text spacing, admin views)', async () => {
    const tool = read(root, 'scripts', 'check-a11y.mjs');
    for (const part of ['wcag22Probe', 'textSpacing', "obscured === 'hidden'", '3.3.8 paste is blocked', '1.3.5', "'#admin-tabs a[data-view]'", "'/no-such-page'", "'/edu/'", "arg('width')"]) assert.ok(tool.includes(part), part);
  });
}

module.exports = { hardeningA11yChecks };
