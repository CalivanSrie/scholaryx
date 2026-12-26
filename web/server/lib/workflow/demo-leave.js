'use strict';

const { HttpError, str } = require('../http');
const { leaveSample } = require('../approvals/facts');

const TYPE = 'demo.leave';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 30;
const MAX_OPEN = 5;

const STEPS = [
  {
    id: 'advisor',
    name: { en: 'Advisor', th: 'อาจารย์ที่ปรึกษา' },
    approvers: [{ kind: 'advisor' }],
    mode: 'any',
    parallel: false,
    slaHours: 72,
    escalateTo: { kind: 'role', roleId: 'department_head', scope: 'case' },
    requireProof: false,
  },
  {
    id: 'head',
    name: { en: 'Head of department', th: 'หัวหน้าสาขา' },
    approvers: [{ kind: 'role', roleId: 'department_head', scope: 'case' }],
    mode: 'any',
    parallel: false,
    slaHours: 72,
    escalateTo: { kind: 'role', roleId: 'dean', scope: 'case' },
    requireProof: false,
  },
  {
    id: 'registrar',
    name: { en: 'Registrar', th: 'งานทะเบียน' },
    approvers: [{ kind: 'role', roleId: 'registrar', scope: 'case' }],
    mode: 'any',
    parallel: false,
    slaHours: 48,
    escalateTo: null,
    requireProof: true,
  },
];

const enabled = (env = process.env) => env.SCX_WORKFLOW_DEMO === '1';

function readLeave(body = {}) {
  const fields = {};
  const reason = str(body.reason, 500);
  const from = str(body.from, 10);
  const to = str(body.to, 10);
  if (!reason) fields.reason = 'required';
  const start = DATE.test(from) ? Date.parse(`${from}T00:00:00Z`) : NaN;
  const end = DATE.test(to) ? Date.parse(`${to}T00:00:00Z`) : NaN;
  if (!Number.isFinite(start)) fields.from = 'invalid';
  if (!Number.isFinite(end) || (Number.isFinite(start) && (end < start || end - start > (MAX_DAYS - 1) * 864e5))) fields.to = 'invalid';
  if (Object.keys(fields).length) {
    const err = new HttpError(400, 'invalid_fields');
    err.fields = fields;
    throw err;
  }
  return { reason, from, to, days: Math.round((end - start) / 864e5) + 1 };
}

function registerDemoLeave(workflow) {
  workflow.registerType(TYPE, {
    feature: 'workflow',
    name: { en: 'Leave of absence (sample)', th: 'ลาเรียน (ตัวอย่าง)' },
    defaultSteps: STEPS,
    describe: (c) => {
      const p = c.payload || {};
      return [
        { label: { en: 'Reason', th: 'เหตุผล' }, value: p.reason || '' },
        { label: { en: 'From', th: 'ตั้งแต่' }, value: p.from || '' },
        { label: { en: 'To', th: 'ถึง' }, value: p.to || '' },
        { label: { en: 'Days', th: 'จำนวนวัน' }, value: String(p.days || '') },
      ];
    },
    facts: leaveSample,
  });
}

module.exports = { TYPE, STEPS, MAX_OPEN, enabled, readLeave, registerDemoLeave };
