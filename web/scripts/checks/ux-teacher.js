'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const PAGES = [
  'teacher.js', 'teaching-timetables.js', 'class-lists.js', 'attendance.js', 'attendance-teach.js', 'attendance-common.js', 'attend.js',
  'grade-entry.js', 'grade-entry-grid.js', 'grade-entry-setup.js', 'grade-entry-changes.js', 'grade-staff-common.js', 'grade-staff-chart.js',
  'assignments.js', 'assignments-teach.js', 'assignments-batch.js', 'assignments-scoring.js', 'assignments-common.js', 'sign.js',
  'advisees.js', 'advisees-office.js', 'advisor.js', 'evaluation-results.js', 'intern-evaluate.js', 'internships-supervise.js',
  'thesis.js', 'integrity.js', 'scholarships-office-review.js', 'inbox.js', 'admissions-office-review.js',
];
const CSS = ['teacher.css', 'teaching-timetables.css', 'class-lists.css', 'attendance.css', 'grade-entry.css', 'grade-staff.css', 'assignments.css', 'sign.css',
  'advisees.css', 'advisor.css', 'evaluation.css', 'intern-evaluate.css', 'internships.css', 'thesis.css', 'integrity.css', 'inbox.css', 'admissions-review.css'];

const page = (root, file) => fs.readFileSync(path.join(root, 'public', 'js', 'pages', file), 'utf8');
const sheet = (root, file) => fs.readFileSync(path.join(root, 'public', 'css', 'pages', file), 'utf8');
const existing = (root, list, dir) => list.filter((f) => fs.existsSync(path.join(root, 'public', ...dir, f)));

function argsOf(src, open) {
  const out = [];
  let depth = 0;
  let cur = '';
  let quote = null;
  for (let i = open; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      cur += c;
      if (c === '\\') {
        cur += src[i + 1];
        i += 1;
      } else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      cur += c;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') {
      depth += 1;
      if (depth === 1) continue;
    }
    if (c === ')' || c === ']' || c === '}') {
      depth -= 1;
      if (depth === 0) {
        out.push(cur);
        return out;
      }
    }
    if (c === ',' && depth === 1) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  return out;
}

function nullInserts(src) {
  const found = [];
  const re = /\.(replaceChildren|append|prepend|before|after)\(/g;
  let m;
  while ((m = re.exec(src))) {
    for (const arg of argsOf(src, m.index + m[0].length - 1)) {
      const a = arg.trim();
      if (a.startsWith('...')) continue;
      if (/(^|[?:]\s*)null$/.test(a) || /\?\s*null\s*:/.test(a)) found.push(`line ${src.slice(0, m.index).split('\n').length}: ${a.replace(/\s+/g, ' ').slice(0, 80)}`);
    }
  }
  return found;
}

async function uxTeacherChecks({ check, root }) {
  await check('ux-teacher: teacher and approver pages never hand null to replaceChildren/append (the page would show the word "null")', () => {
    const bad = [];
    for (const f of existing(root, PAGES, ['js', 'pages'])) for (const hit of nullInserts(page(root, f))) bad.push(`${f} ${hit}`);
    assert.deepEqual(bad, []);
  });

  await check('ux-teacher: the grade sheet lists students by student number and names the course even when opened from a link', () => {
    const grid = page(root, 'grade-entry-grid.js');
    assert.match(grid, /const rows = \[\.\.\.entries\]\.sort\(\(a, b\) => String\(a\.studentId[^\n]*numeric: true/);
    const entry = page(root, 'grade-entry.js');
    assert.match(entry, /sectionTitle\(summary \|\| data\.section/);
    assert.doesNotMatch(entry, /\[sheet\.courseCode, sheet\.sectionId\]/);
  });

  await check('ux-teacher: no browser confirm/alert/prompt box on teacher and approver pages (the system box is used)', () => {
    for (const f of existing(root, PAGES, ['js', 'pages'])) assert.doesNotMatch(page(root, f), /window\.(confirm|alert|prompt)\(/, f);
    assert.match(page(root, 'assignments-teach.js'), /confirmBox\(t\('assignments\.confirmDelete'\), \{ danger: true/);
  });

  await check('ux-teacher: a button that is sending shows aria-busy instead of being switched off (keyboard focus stays)', () => {
    for (const f of ['scholarships-office-review.js', 'admissions-office-review.js']) {
      const src = page(root, f);
      assert.doesNotMatch(src, /\b(save|send|b)\.disabled = (true|false)/, f);
      assert.match(src, /setAttribute\('aria-busy', 'true'\)/, f);
    }
  });

  await check('ux-teacher: roll-call marks not yet saved are sent before the teacher closes, extends or leaves the session, and leaving the page warns', () => {
    const src = page(root, 'attendance-teach.js');
    assert.match(src, /form = h\('form', \{ class: 'att-form att-roll', method: 'post' \}/);
    assert.match(src, /form\.dispatchEvent\(new Event\('input', \{ bubbles: true \}\)\)/);
    assert.match(src, /form\.flush = closed \? async \(\) => false : send;/);
    assert.match(src, /if \(what !== 'cancel'\) await flush\(\);/);
    assert.match(src, /btn\(t\('attendance\.back'\), async \(\) => \{ await flush\(\); return back\(\); \}\)/);
  });

  await check('ux-teacher: page styles of these pages use rem and colour tokens (no new px sizes, no white written as #fff for a background)', () => {
    for (const f of existing(root, CSS, ['css', 'pages'])) {
      const text = sheet(root, f).replace(/@media[^{]*\{/g, '');
      const px = [...text.matchAll(/(?<![\w.-])(\d*\.?\d+)px\b/g)].map((m) => Number(m[1])).filter((n) => n > 2 && n !== 999);
      assert.deepEqual(px, [], `${f} px sizes`);
      assert.doesNotMatch(text, /background:\s*#fff\b/i, f);
    }
  });
}

module.exports = { uxTeacherChecks, nullInserts };
