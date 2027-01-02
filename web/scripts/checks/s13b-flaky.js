// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const { findLeaks, numbersIn } = require('../lib/leaks');

function cleanCase() {
  const at = '2026-12-19T01:30:00.130Z';
  return {
    id: 'wf_aa5111e1303a0c4130913022d243e82130',
    reference: 'WF-D130F90D',
    type: 'admissions.application',
    subjectUserId: 'db0dce9b-b130-4951-0130-f293b74c9110',
    unitId: 'ou_jO130aXrN-_130',
    title: { en: 'Admission application RV1130A-00130', th: 'ใบสมัคร RV1130A-00130' },
    payload: { applicationId: 'aa_5111e130-3a0c-4130-9130-22d243e82130', roundId: 'ar_0130abcd-5dab-4110-a090-109f38641090', number: 'RV1130A-00130' },
    context: { committee: ['8ecfcebb-e28c-4285-b63f-c3854afa0130', 'c1aca829-a560-444c-b026-09827e4a0110'] },
    version: 'adwDDMmp_130-xuxtgtG2NpCYnb24bmwdib2ZB110s',
    status: 'approved',
    round: 1,
    steps: [{
      stepId: 'committee', slaHours: 336, status: 'done', activatedAt: at, dueAt: '2027-01-02T13:10:00.110Z', doneAt: '2026-12-19T09:00:00.090Z',
      decisions: [{ by: '8ecfcebb-e28c-4285-b63f-c3854afa0130', byName: 'Committee One', action: 'approve', note: '', version: 'a-130_b', at }],
    }],
    history: [{ at, action: 'started', by: 'db0dce9b-b130-4951-0130-f293b74c9110', byName: 'Admissions Manager' }],
    createdAt: at,
    updatedAt: 1765130000110,
  };
}

async function s13bFlakyChecks({ check }) {
  const { pauseNoticeWaits } = require('./protected-holds');
  const { CASE_LEAKS } = require('./admissions-review');

  await check('s13b flaky: a pause notice that went out after a restart has left the queue before the queue is counted, even when the mail server answers slowly', async () => {
    await pauseNoticeWaits({ smtp: { acceptDelayMs: 300 } });
  });

  await check('s13b flaky: the admissions case check does not see a score in ids, numbers, versions or times that only contain its digits', async () => {
    const c = cleanCase();
    assert.ok(JSON.stringify(c.payload).includes('130'), 'the old text search would have called this a leak');
    assert.deepEqual(findLeaks(c, CASE_LEAKS), []);
    assert.deepEqual(numbersIn('2026-12-19T01:30:00.130Z aa_5111e130-4130 RV1130A-00130 x_130-a 0130'), [30]);
  });

  await check('s13b flaky: the admissions case check still finds a score, note or name in any form a leak could take', async () => {
    const leaks = [
      ['a number', (c) => { c.payload.total = 130; }],
      ['a decimal number', (c) => { c.payload.extra = 130.0; }],
      ['the mean', (c) => { c.context.m = 110; }],
      ['the other total', (c) => { c.steps[0].decisions[0].note = 'gave 90'; }],
      ['a string', (c) => { c.payload.s = '130'; }],
      ['a decimal string', (c) => { c.payload.s = '130.00'; }],
      ['in a sentence', (c) => { c.title.en = 'Scored 130.'; }],
      ['in a fraction', (c) => { c.title.th = 'คะแนน 130/150'; }],
      ['in brackets', (c) => { c.payload.number = 'RV1130A-00130 (130)'; }],
      ['after a sign', (c) => { c.history[0].byName = 'score=130'; }],
      ['inside JSON text', (c) => { c.payload.blob = JSON.stringify({ t: 130 }); }],
      ['in a key', (c) => { c.payload['130'] = true; }],
      ['a score item', (c) => { c.payload.review = { interview: 1 }; }],
      ['a score key', (c) => { c.context.scores = []; }],
      ['the note', (c) => { c.history[0].note = 'NOTE-MARK-4402 private view'; }],
      ['part of the note', (c) => { c.steps[0].decisions[0].note = 'see NOTE-MARK'; }],
      ['the name', (c) => { c.title.en = 'APPLICANT-NAME-7731 abc'; }],
      ['part of the name', (c) => { c.payload.who = 'APPLICANT-NAME'; }],
      ['deep in a list', (c) => { c.steps[0].decisions.push({ x: [{ y: [130] }] }); }],
    ];
    const missed = [];
    for (const [label, leak] of leaks) {
      const c = cleanCase();
      leak(c);
      if (!findLeaks(c, CASE_LEAKS).length) missed.push(label);
    }
    assert.deepEqual(missed, []);
  });
}

module.exports = { s13bFlakyChecks };
