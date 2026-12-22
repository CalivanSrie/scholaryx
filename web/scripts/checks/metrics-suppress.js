'use strict';

const assert = require('node:assert/strict');

const D = require('../../server/lib/metrics/defs');
const S = require('../../server/lib/metrics/suppress');

const kinds = { root: 'university', fac: 'faculty', dept: 'department', dept2: 'department' };
const kindOf = (id) => kinds[id] || '';
const values = (out) => out.rows.map((r) => r.value);

async function metricsSuppressChecks({ check }) {
  D.builtIns();
  const grades = D.get('grades.distribution');
  const people = D.get('students.active');
  const retention = D.get('students.retention');
  const awards = D.get('scholarships.awards');
  const pending = D.get('workflow.pending');

  await check('metrics small cells: an "always" cell under k is hidden together with the next smallest cell of its line, never shown as 0', async () => {
    const rows = [{ letter: 'A', value: 10 }, { letter: 'B', value: 3 }, { letter: 'C', value: 7 }, { letter: 'D', value: 12 }];
    const out = S.apply(grades, rows, { by: ['letter'], k: 5, kindOf, selected: 'fac' });
    assert.deepEqual(values(out), [10, null, null, 12]);
    assert.equal(out.suppressed, true);
    assert.deepEqual(out.rows.map((r) => r.suppressed), [false, true, true, false]);
    const none = S.apply(grades, [{ letter: 'A', value: 10 }, { letter: 'B', value: 6 }], { by: ['letter'], k: 5 });
    assert.equal(none.suppressed, false);
    const raised = S.apply(grades, rows, { by: ['letter'], k: 8 });
    assert.deepEqual(values(raised), [10, null, null, 12]);
    const two = S.apply(grades, [{ letter: 'A', value: 2 }, { letter: 'B', value: 4 }, { letter: 'C', value: 9 }], { by: ['letter'], k: 5 });
    assert.deepEqual(values(two), [null, null, 9], 'two primary cells already protect each other');
  });

  await check('metrics small cells: in a two-way table the hidden cell is protected in its row and in its column', async () => {
    const rows = [];
    const grid = { t1: { A: 9, B: 2, C: 8 }, t2: { A: 7, B: 11, C: 6 } };
    for (const [term, row] of Object.entries(grid)) for (const [letter, value] of Object.entries(row)) rows.push({ term, letter, value });
    const out = S.apply(grades, rows, { by: ['term', 'letter'], k: 5 });
    const hidden = out.rows.filter((r) => r.suppressed).map((r) => `${r.term}${r.letter}`).sort();
    assert.ok(hidden.includes('t1B'));
    const inRow = (t) => hidden.filter((h) => h.startsWith(t)).length;
    const inCol = (l) => hidden.filter((h) => h.endsWith(l)).length;
    for (const t of ['t1', 't2']) assert.notEqual(inRow(t), 1, `row ${t} ${hidden}`);
    for (const l of ['A', 'B', 'C']) assert.notEqual(inCol(l), 1, `column ${l} ${hidden}`);
    for (const r of out.rows.filter((x) => x.suppressed)) assert.equal(r.value, null);
  });

  await check('metrics small cells: "people" counts hide cells only below faculty level when broken down by two or more dimensions', async () => {
    const one = S.apply(people, [{ unit: 'dept', value: 2 }, { unit: 'dept2', value: 30 }], { by: ['unit'], k: 5, kindOf, selected: 'fac' });
    assert.deepEqual(values(one), [2, 30], 'one dimension shows every count');
    const rows = [{ unit: 'dept', status: 'studying', value: 2 }, { unit: 'dept', status: 'leave', value: 9 }, { unit: 'dept2', status: 'studying', value: 30 }, { unit: 'dept2', status: 'leave', value: 8 }];
    const low = S.apply(people, rows, { by: ['unit', 'status'], k: 5, kindOf, selected: 'fac' });
    assert.equal(low.rows[0].value, null);
    assert.equal(low.suppressed, true);
    const facRows = [{ unit: 'fac', status: 'studying', value: 2 }, { unit: 'fac', status: 'leave', value: 9 }];
    const high = S.apply(people, facRows, { by: ['unit', 'status'], k: 5, kindOf, selected: 'root' });
    assert.deepEqual(values(high), [2, 9], 'faculty cells stay exact');
    const inside = S.apply(people, [{ status: 'studying', admitYear: 2024, value: 3 }, { status: 'studying', admitYear: 2025, value: 12 }], { by: ['status', 'admitYear'], k: 5, kindOf, selected: 'dept' });
    assert.equal(inside.rows[0].value, null, 'a department picked as the unit is below faculty level');
  });

  await check('metrics small cells: percentages with a denominator under k are hidden, measures of one cell go together, "never" counts stay exact', async () => {
    const ret = S.apply(retention, [{ admitYear: 2023, after: 1, value: 75, of: 4, count: 3 }, { admitYear: 2024, after: 1, value: 90, of: 20, count: 18 }, { admitYear: 2025, after: 1, value: 80, of: 10, count: 8 }], { by: ['admitYear'], k: 5 });
    assert.deepEqual(ret.rows.map((r) => [r.value, r.of]), [[null, null], [90, 20], [null, null]], 'the smallest other cohort is hidden too, so the total cannot give the small one back');
    assert.ok(ret.rows.every((r) => !('count' in r)), 'the numerator is never sent');
    const aw = S.apply(awards, [
      { unit: 'dept', callStatus: 'open', measure: 'awards', value: 2 }, { unit: 'dept', callStatus: 'open', measure: 'satang', value: 2000000 },
      { unit: 'dept', callStatus: 'announced', measure: 'awards', value: 9 }, { unit: 'dept', callStatus: 'announced', measure: 'satang', value: 9000000 },
      { unit: 'dept2', callStatus: 'open', measure: 'awards', value: 12 }, { unit: 'dept2', callStatus: 'open', measure: 'satang', value: 1 },
    ], { by: ['unit', 'callStatus'], k: 5, kindOf, selected: 'fac' });
    assert.equal(aw.rows[0].value, null);
    assert.equal(aw.rows[1].value, null, 'the amount of a hidden award count is hidden too');
    const never = S.apply(pending, [{ type: 'x', value: 1 }, { type: 'y', value: 2 }], { by: ['type'], k: 5 });
    assert.deepEqual(values(never), [1, 2]);
    assert.equal(never.suppressed, false);
  });

  await check('metrics small cells: tiles hide an "always" total and a percentage under k, other totals stay exact', async () => {
    assert.deepEqual(S.tile(grades, { value: 3 }, 5), { value: null, suppressed: true });
    assert.deepEqual(S.tile(grades, { value: 0 }, 5), { value: 0, suppressed: false });
    assert.deepEqual(S.tile(people, { value: 2 }, 5), { value: 2, suppressed: false });
    assert.deepEqual(S.tile(retention, { value: 50, of: 4, count: 2 }, 5), { value: null, of: null, suppressed: true });
    assert.deepEqual(S.tile(retention, { value: 80, of: 10, count: 8 }, 5), { value: 80, of: 10, suppressed: false });
    assert.deepEqual(D.tileOf(retention, [{ after: 1, value: 50, of: 4, count: 2 }, { after: 1, value: 100, of: 6, count: 6 }, { after: 2, value: 0, of: 10, count: 0 }], { after: [1, 2] }), { value: 80, of: 10, count: 8 });
  });

  await check('metrics registry: defineMetric checks its fields, always starts the rights with dashboard.view and refuses a key twice', async () => {
    assert.throws(() => D.defineMetric({ key: 'Bad key', feature: null, rights: [], name: { en: 'x', th: 'x' }, unit: 'people', dims: ['unit'], suppress: 'never', compute: () => [] }));
    assert.throws(() => D.defineMetric({ key: 'students.active', feature: null, rights: [], name: { en: 'x', th: 'x' }, unit: 'people', dims: ['unit'], suppress: 'never', compute: () => [] }));
    assert.throws(() => D.defineMetric({ key: 'check.badUnit', feature: null, rights: [], name: { en: 'x', th: 'x' }, unit: 'euro', dims: ['unit'], suppress: 'never', compute: () => [] }));
    assert.deepEqual([...D.get('fees.totals').rights], ['dashboard.view', 'fees.view']);
    assert.deepEqual([...D.get('students.active').rights], ['dashboard.view']);
    assert.equal(D.list().length >= 13, true);
  });
}

module.exports = { metricsSuppressChecks };
