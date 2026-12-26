'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const read = (root, ...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const page = (root, file) => read(root, 'public', 'js', 'pages', file);
const css = (root, file) => read(root, 'public', 'css', file);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const EMPTY_LISTS = [
  ['admissions-office-enrol.js', 'admissions.enrol.none'],
  ['admissions-office-enrol.js', 'admissions.enrol.noRounds'],
  ['admissions-office-rounds.js', 'admissions.rounds.none'],
  ['privacy-office.js', 'privacy.office.noPurposes'],
  ['privacy-office.js', 'privacy.office.noRequests'],
  ['privacy-office-notices.js', 'privacy.office.noNotices'],
  ['evaluation-office-rounds.js', 'evaluation.noRounds'],
  ['exam-office.js', 'exams.noBatches'],
  ['exam-office-slots.js', 'exams.noSlots'],
  ['feedback-office.js', 'feedback.office.none'],
  ['bookings-office.js', 'bookings.noBookings'],
  ['bookings-office-resources.js', 'bookings.noResources'],
  ['registration-office.js', 'registration.office.none'],
  ['registration-office-requests.js', 'registration.office.empty'],
  ['fees-office.js', 'fees.noStudents'],
  ['fees-office.js', 'fees.noInvoices'],
  ['fees-office-payments.js', 'fees.noPayments'],
  ['fees-office-payments.js', 'fees.noReceipts'],
  ['fees-office-setup.js', 'fees.noItems'],
  ['fees-office-setup.js', 'fees.noRules'],
  ['fees-office-setup.js', 'fees.noRuns'],
  ['scholarships-office-calls.js', 'scholarships.noCalls'],
  ['scholarships-office-review.js', 'scholarships.noApplications'],
  ['scholarships-office.js', 'scholarships.noAwards'],
  ['scholarships-office.js', 'scholarships.noReport'],
  ['activities-office.js', 'activities.none'],
  ['activities-office-setup.js', 'activities.claim.noneOffice'],
  ['activities-office-setup.js', 'activities.noHours'],
  ['activities-office-setup.js', 'activities.report.none'],
  ['internships-office.js', 'internships.noneFound'],
  ['internships-office-setup.js', 'internships.noCompanies'],
  ['internships-office-setup.js', 'internships.noPlacements'],
  ['internships-office-setup.js', 'internships.noReport'],
  ['issues-office.js', 'issues.noneHere'],
  ['class-timetable-exams.js', 'exams.none'],
];

const BUSY_FILES = ['admissions-office-enrol.js', 'admissions-office-review.js', 'announcements.js', 'data-quality.js', 'fees-office-payments.js',
  'scholarships-office.js', 'scholarships-office-calls.js', 'scholarships-office-review.js', 'staff-news.js', 'exam-office-slots.js'];

const SETTINGS_FORMS = [
  ['grade-office-settings.js', 'go-settings'],
  ['registration-office-settings.js', 'rg-card'],
  ['scholarships-office.js', 'sch-form'],
  ['admissions-office-settings.js', 'ao-panel'],
  ['bookings-office.js', 'bk-form'],
  ['evaluation-office-forms.js', 'evo-form'],
  ['exam-office.js', 'xo-form'],
  ['feedback-office-settings.js', 'fbo-form'],
  ['fees-office-setup.js', 'fee-form'],
  ['internships-office-setup.js', 'in-form'],
  ['issues-office-settings.js', 'iss-form'],
  ['activities-office-setup.js', 'ac-form'],
  ['privacy-office.js', 'po-panel'],
  ['academics-terms.js', 'card ac-block'],
];

function settingsForm(src, fn) {
  const start = src.indexOf(fn);
  assert.ok(start >= 0, fn);
  const rest = src.slice(start);
  const end = rest.indexOf('\n}\n');
  return (end > 0 ? rest.slice(0, end) : rest).split("h('form'").slice(0, 2).join("h('form'");
}

const SETTINGS_FN = {
  'grade-office-settings.js': 'const form = ',
  'registration-office-settings.js': 'const form = ',
  'scholarships-office.js': 'async function settingsView',
  'admissions-office-settings.js': 'const form = ',
  'bookings-office.js': 'async function settingsView',
  'evaluation-office-forms.js': 'async function settingsView',
  'exam-office.js': 'async function settingsView',
  'feedback-office-settings.js': 'const form = ',
  'fees-office-setup.js': 'export async function settingsView',
  'internships-office-setup.js': 'export async function settingsView',
  'issues-office-settings.js': 'const form = ',
  'activities-office-setup.js': 'export async function settingsView',
  'privacy-office.js': 'async function settingsView',
  'academics-terms.js': 'function settingsCard()',
};

async function uxStaffChecks({ check, root }) {
  await check('ux-staff: an empty list on the office pages uses the one shared empty-state look', () => {
    const missing = [];
    for (const [file, key] of EMPTY_LISTS) {
      const re = new RegExp(`h\\('(p|li)', \\{ class: 'empty' \\}, t\\('${esc(key)}'`);
      if (!re.test(page(root, file))) missing.push(`${file} ${key}`);
    }
    assert.deepEqual(missing, []);
    assert.match(css(root, 'components/feedback.css'), /\n\.empty \{[^}]*border: 1px dashed var\(--c-line\)/);
  });

  await check('ux-staff: enrolling applicants asks in the system confirm box, not the browser one', () => {
    const src = page(root, 'admissions-office-enrol.js');
    assert.ok(!src.includes('window.confirm'), 'no window.confirm');
    assert.match(src, /import \{ confirmBox \} from '\.\.\/components\/confirm\.js';/);
    assert.match(src, /await confirmBox\(t\('admissions\.enrol\.confirm'/);
  });

  await check('ux-staff: cancelling an exam asks first (cancel is the safe default), then sends', () => {
    const src = page(root, 'exam-office-slots.js');
    const at = src.indexOf("cancel.addEventListener('click'");
    assert.ok(at > 0);
    const handler = src.slice(at, src.indexOf('/cancel`', at));
    assert.match(handler, /if \(!\(await confirmBox\([^)]*\{ danger: true, confirmLabel: t\('exams\.cancel'\), cancelLabel: t\('common\.back'\) \}\)\)\) return;/);
    assert.match(src, /import \{ confirmBox \} from '\.\.\/components\/confirm\.js';/);
  });

  await check('ux-staff: the exam list names its course column for what it shows (the name in the page language)', () => {
    const src = page(root, 'exam-office-slots.js');
    assert.ok(!src.includes("t('exams.col.nameEn')"), 'the column shows pick(courseName), not the English name');
    assert.match(src, /t\('exams\.col\.code'\), t\('gradestaff\.student\.name'\)/);
  });

  await check('ux-staff: "problems to fix before publishing" is red only when there are some', () => {
    const src = page(root, 'exam-office-conflicts.js');
    assert.ok(!src.includes("h('h2', { class: 'xo-title xo-blocking' }"), 'not red at zero');
    assert.match(src, /class: data\.blocking\.length \? 'xo-title xo-blocking' : 'xo-title'/);
  });

  await check('ux-staff: the activity office shows no blank box where nothing has been opened yet', () => {
    assert.match(css(root, 'pages/activities.css'), /\.ac-panel:empty \{ display: none; \}/);
  });

  await check('ux-staff: the scholarship lists show page buttons only when there is more than one page', () => {
    assert.match(page(root, 'scholarships-office.js'), /function pager\(offset, total, go\) \{\n\s*if \(total <= PAGE\) return '';/);
    for (const file of ['scholarships-office-calls.js', 'scholarships-office-review.js']) assert.match(page(root, file), /pagerBar\(\{ offset: filters\.offset, size: PAGE, total: data\.total,/, file);
    assert.match(read(root, 'public', 'js', 'components', 'pager.js'), /if \(!after && offset <= 0\) return box;/);
    assert.match(read(root, 'public', 'css', 'components', 'pager.css'), /\.pager:empty \{ display: none; \}/);
  });

  await check('ux-staff: buttons on the office pages show "working" with aria-busy and keep keyboard focus (no disabled while sending)', () => {
    const bad = [];
    for (const file of BUSY_FILES) {
      const src = page(root, file);
      for (const m of src.matchAll(/\b\w+\.disabled = (true|false);/g)) bad.push(`${file}: ${m[0]}`);
    }
    assert.deepEqual(bad, []);
    assert.match(page(root, 'fees-office-payments.js'), /const run = formRunner\(form, error/);
    assert.match(page(root, 'fees-invoice.js'), /export function formRunner\([^]*?formSender\(form,/);
    const sender = read(root, 'public', 'js', 'core', 'form-send.js');
    assert.match(sender, /if \(sending\) return;/);
    assert.match(sender, /setAttribute\('aria-busy', 'true'\)[^]*finally \{[^]*removeAttribute\('aria-busy'\)/);
  });

  await check('ux-staff: a student number or code in a table is not split across lines', () => {
    const table = css(root, 'components/table.css');
    const rule = table.match(/\.data-table th, \.data-table td \{([^}]*)\}/);
    assert.ok(rule);
    assert.match(rule[1], /overflow-wrap: break-word;/);
    assert.ok(!/anywhere/.test(rule[1]));
    assert.match(table, /\.table-scroll \{[^}]*overflow-x: auto;/);
  });

  await check('ux-staff: leaving an office settings form with unsaved changes asks first, as the staff editors do', () => {
    assert.match(read(root, 'public', 'js', 'core', 'guards.js'), /form\.matches\('\[method="post"\]'\)/);
    const bad = [];
    for (const [file, cls] of SETTINGS_FORMS) {
      const part = settingsForm(page(root, file), SETTINGS_FN[file]);
      if (!new RegExp(`h\\('form', \\{ method: 'post', class: '${esc(cls)}'`).test(part)) bad.push(file);
    }
    assert.deepEqual(bad, []);
  });
}

module.exports = { uxStaffChecks };
