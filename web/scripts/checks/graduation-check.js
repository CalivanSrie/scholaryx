'use strict';

const assert = require('node:assert/strict');

const FLAGS = {
  A: [4, true, true], 'B+': [3.5, true, true], B: [3, true, true], 'C+': [2.5, true, true], C: [2, true, true], 'D+': [1.5, true, true], D: [1, true, true], F: [0, true, false],
  S: [null, false, true], U: [null, false, false], I: [null, false, false], W: [null, false, false],
};

let n = 0;
function row(courseCode, termId, letter, credits = 3, { locked = false } = {}) {
  n += 1;
  if (locked) return { gradeId: `g${n}`, termId, sectionId: `${termId}|${courseCode}|01`, courseCode, credits, letter: null, points: null, gpa: false, earn: false, register: true, locked: true, repeat: 'counted' };
  const [points, gpa, earn] = FLAGS[letter];
  return { gradeId: `g${n}`, termId, sectionId: null, courseCode, credits, letter, points, gpa, earn, register: true, locked: false, repeat: 'counted' };
}

const CURRICULUM = {
  id: 'cur-check', code: 'CHK', name: { en: 'Check', th: 'ตรวจ' }, totalCredits: 18,
  categories: [
    { key: 'gen', name: { en: 'General', th: 'ศึกษาทั่วไป' }, minCredits: 6 },
    { key: 'major', name: { en: 'Major', th: 'เฉพาะ' }, minCredits: 9 },
    { key: 'core', name: { en: 'Core', th: 'แกน' }, minCredits: 3 },
    { key: 'free', name: { en: 'Free', th: 'เสรี' }, minCredits: 3 },
  ],
  courses: [
    { courseCode: 'GE101', categoryKey: 'gen' }, { courseCode: 'GE102', categoryKey: 'gen' },
    { courseCode: 'MJ201', categoryKey: 'major' }, { courseCode: 'MJ202', categoryKey: 'major' }, { courseCode: 'CO301', categoryKey: 'core' },
  ],
};

function rulesOf(extra = {}) {
  const { defaultsFor } = require('../../server/lib/graduation/rules');
  const base = defaultsFor(CURRICULUM);
  base.categories.core.parentKey = 'major';
  base.categories.free.free = true;
  return { ...base, version: 3, minGpax: 2, ...extra };
}

async function graduationCheckChecks({ check }) {
  const { compute, honoursOf } = require('../../server/lib/graduation/check');
  const S = require('../../server/lib/grades/scale');
  const math = await S.loadMath();
  const terms = ['2567-1', '2567-2', '2568-1', '2568-2'];
  const termOrder = new Map(terms.map((t, i) => [t, i]));
  const run = (rows, { rules, ...opts } = {}) => compute({ curriculum: CURRICULUM, rows, termOrder, math, repeat: 'latest', decimals: 2, gpax: 3, ...opts, rules: rulesOf(rules) });
  const cat = (out, key) => {
    const all = [];
    const walk = (list) => list.forEach((c) => { all.push(c); walk(c.children); });
    walk(out.categories);
    return all.find((c) => c.key === key);
  };
  const course = (out, code) => out.courses.find((c) => c.courseCode === code) || out.notCounted.find((c) => c.courseCode === code);

  await check('graduation check: an equivalent code counts as its curriculum course; a passed course outside the curriculum goes to the free category, a failed one is not counted', async () => {
    const out = run([row('OLD101', '2567-1', 'B'), row('XX900', '2567-1', 'A'), row('XX901', '2567-1', 'F')], { rules: { equivalents: [{ courseCode: 'GE101', equals: ['OLD101'] }] } });
    assert.equal(course(out, 'GE101').cs, 3);
    assert.equal(course(out, 'GE101').attempts[0].letter, 'B');
    assert.equal(course(out, 'XX900').categoryKey, 'free');
    assert.equal(cat(out, 'free').cs, 3);
    assert.ok(out.notCounted.some((c) => c.courseCode === 'XX901'), 'the failed outside course is not counted');
    assert.ok(!out.courses.some((c) => c.courseCode === 'OLD101'));
  });

  await check('graduation check: repeat rule latest, best and all; C.Earn counts a course once', async () => {
    const rows = () => [row('MJ201', '2567-1', 'B'), row('MJ201', '2567-2', 'C')];
    const latest = course(run(rows(), { repeat: 'latest' }), 'MJ201');
    assert.deepEqual([latest.ca, latest.cs, latest.cg, latest.pt], [3, 3, 3, 6]);
    const best = course(run(rows(), { repeat: 'best' }), 'MJ201');
    assert.deepEqual([best.ca, best.cs, best.cg, best.pt], [3, 3, 3, 9]);
    const all = course(run(rows(), { repeat: 'all' }), 'MJ201');
    assert.deepEqual([all.ca, all.cs, all.cg, all.pt], [6, 3, 6, 15]);
    assert.equal(all.avg, 2.5);
    assert.equal(all.max, 3);
    assert.deepEqual(all.attempts.map((a) => a.letter), ['B', 'C']);
  });

  await check('graduation check: S earns credits without GPA, U earns nothing; I, a locked row and a course in progress are waiting (CW)', async () => {
    const out = run([row('GE101', '2567-1', 'S'), row('GE102', '2567-1', 'U'), row('MJ201', '2567-1', 'I'), row('MJ202', '2567-2', null, 3, { locked: true })],
      { inProgress: [{ courseCode: 'CO301', termId: '2568-1', credits: 3 }] });
    assert.deepEqual([course(out, 'GE101').cs, course(out, 'GE101').cg], [3, 0]);
    assert.deepEqual([course(out, 'GE102').cs, course(out, 'GE102').ca], [0, 0]);
    assert.equal(course(out, 'MJ201').cw, 3);
    assert.equal(course(out, 'MJ202').cw, 3);
    assert.equal(course(out, 'MJ202').attempts[0].letter, '-LOCK-');
    assert.equal(course(out, 'CO301').cw, 3);
    assert.equal(out.summary.credits.waiting, 9);
    assert.equal(out.summary.passed, false, 'waiting credits never pass');
  });

  await check('graduation check: transferred credits count only in CS of their course, never in CA, CG, PT, GPA or the major line', async () => {
    const out = run([row('MJ201', '2567-1', 'A')], { transfers: [{ courseCode: 'MJ202', credits: 3 }] });
    const c = course(out, 'MJ202');
    assert.deepEqual([c.cs, c.ca, c.cg, c.pt], [3, 0, 0, 0]);
    assert.equal(cat(out, 'major').gpa, 4);
    assert.equal(out.summary.major.passed, 3, 'the major line leaves the transfer out');
    assert.equal(out.summary.major.registered, 3);
  });

  await check('graduation check: a parent sums its children and fails when a child fails; GPA is truncated', async () => {
    const out = run([row('MJ201', '2567-1', 'A'), row('MJ202', '2567-1', 'B'), row('CO301', '2567-2', 'F', 3)]);
    const major = cat(out, 'major');
    const core = cat(out, 'core');
    assert.equal(major.cs, 6);
    assert.equal(major.ca, 9);
    assert.equal(core.passed, false);
    assert.equal(major.passed, false, 'the parent fails with its child');
    assert.equal(major.number, '2');
    assert.equal(core.number, '2.1');
    assert.equal(major.gpa, 2.33, '21 / 9 = 2.333 truncated');
    const two = run([row('MJ201', '2567-1', 'A'), row('MJ202', '2567-1', 'C+'), row('CO301', '2567-2', 'C')]);
    assert.equal(cat(two, 'major').gpa, 2.83, '25.5 / 9 = 2.8333 truncated, never rounded');
  });

  await check('graduation check: every requirement met passes; GPAX, tests and missing credits each block; the digest follows letters, transfers and tests', async () => {
    const good = [row('GE101', '2567-1', 'A'), row('GE102', '2567-1', 'A'), row('MJ201', '2567-2', 'B'), row('MJ202', '2567-2', 'B'), row('CO301', '2568-1', 'B'), row('XX900', '2568-1', 'C')];
    const ok = run(good, { tests: [{ typeKey: 'english_exit', name: { en: 'E', th: 'E' }, passed: true }] });
    assert.equal(ok.summary.passed, true, JSON.stringify(ok.summary));
    assert.equal(ok.summary.credits.passed, 18);
    assert.equal(run(good, { gpax: 1.99 }).summary.passed, false);
    assert.equal(run(good, { tests: [{ typeKey: 'english_exit', name: {}, passed: false }] }).summary.passed, false);
    assert.equal(run(good.slice(1)).summary.passed, false);
    const changed = good.map((r) => ({ ...r }));
    changed[0].letter = 'B';
    assert.notEqual(run(changed).digest, run(good).digest);
    assert.notEqual(run(good, { transfers: [{ courseCode: 'MJ202', credits: 3 }] }).digest, run(good).digest);
    assert.equal(run(good).digest, run(good.map((r) => ({ ...r }))).digest);
  });

  await check('graduation check: a locked row is waiting and adds nothing to GPA, so the student view never shows the hidden letter through a number', async () => {
    const open = run([row('MJ201', '2567-1', 'B')]);
    const lockedA = run([row('MJ201', '2567-1', 'B'), row('MJ202', '2567-2', null, 3, { locked: true })]);
    assert.equal(cat(lockedA, 'major').gpa, cat(open, 'major').gpa);
    assert.equal(cat(lockedA, 'major').pt, cat(open, 'major').pt);
    assert.ok(!JSON.stringify(lockedA).includes('"letter":"A"'));
  });

  await check('graduation honours: first and second by GPAX; F, repeats, transfers and over the normal years each remove honours by the settings', async () => {
    const settings = { first: 3.6, second: 3.25, noFOrU: true, noRepeat: true, withinNormalYears: true, allowTransfer: false };
    const rows = [row('GE101', '2567-1', 'A')];
    assert.equal(honoursOf({ gpax: 3.7, rows, settings }), 'first');
    assert.equal(honoursOf({ gpax: 3.3, rows, settings }), 'second');
    assert.equal(honoursOf({ gpax: 3.2, rows, settings }), null);
    assert.equal(honoursOf({ gpax: 3.7, rows: [...rows, row('GE102', '2567-1', 'F')], settings }), null);
    assert.equal(honoursOf({ gpax: 3.7, rows: [...rows, row('GE101', '2567-2', 'A')], settings }), null);
    assert.equal(honoursOf({ gpax: 3.7, rows, transfers: [{ courseCode: 'X', credits: 3 }], settings }), null);
    assert.equal(honoursOf({ gpax: 3.7, rows, transfers: [{ courseCode: 'X', credits: 3 }], settings: { ...settings, allowTransfer: true } }), 'first');
    assert.equal(honoursOf({ gpax: 3.7, rows, yearOfStudy: 5, normalYears: 4, settings }), null);
  });

  await check('graduation rules: bad categories, cycles, two free categories, GPAX and years out of range, unknown tests and self equivalents are refused', async () => {
    const { readRules } = require('../../server/lib/graduation/rules');
    const opts = { curriculum: CURRICULUM, maxPoints: 4, testKeys: new Set(['english_exit']) };
    const fields = (body) => {
      try {
        readRules(body, opts);
        return null;
      } catch (err) {
        assert.equal(err.code, 'invalid_fields');
        return err.fields;
      }
    };
    assert.equal(fields({}), null);
    assert.ok(fields({ categories: { nope: { order: 1 } } })['categories.nope']);
    assert.ok(fields({ categories: { gen: { parentKey: 'major' }, major: { parentKey: 'gen' } } })['categories.gen.parentKey']);
    assert.ok(fields({ categories: { gen: { free: true }, free: { free: true } } }).categories);
    assert.ok(fields({ minGpax: 4.5 }).minGpax);
    assert.ok(fields({ minGpax: 2.005 }).minGpax);
    assert.ok(fields({ normalYears: 5, maxYears: 4 }).maxYears);
    assert.ok(fields({ tests: ['it_exit'] }).tests);
    assert.ok(fields({ equivalents: [{ courseCode: 'GE101', equals: ['GE101'] }] })['equivalents.0.equals']);
    assert.ok(fields({ extra: 1 }).extra);
  });
}

module.exports = { graduationCheckChecks };
