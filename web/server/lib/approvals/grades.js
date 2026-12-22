'use strict';

const { createGradeService } = require('../grades');

const step = (id, name, approvers, requireProof = true) => ({ id, name, approvers, mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof });
const perm = (permission) => [{ kind: 'permission', permission }];
const REVIEW = { en: 'Review in the unit', th: 'ตรวจทานในหน่วยงาน' };
const APPROVE = { en: 'Approval by the registrar', th: 'อนุมัติโดยงานทะเบียน' };

const TYPES = { sheet: 'grades.sheet', change: 'grades.change', appeal: 'grades.appeal', import: 'grades.import' };

const REQUIRED = { [TYPES.sheet]: ['review', 'approve'], [TYPES.change]: ['review', 'registrar'], [TYPES.appeal]: ['teacher'], [TYPES.import]: ['registrar'] };

const DEFS = [
  [TYPES.sheet, { en: 'Grade sheet', th: 'ใบส่งเกรด' }, [step('review', REVIEW, perm('grades.review')), step('approve', APPROVE, perm('grades.approve'))], ['approve', 'return'], true],
  [TYPES.change, { en: 'Grade change', th: 'การแก้ไขเกรด' }, [
    step('review', REVIEW, perm('grades.review')),
    step('dean', { en: 'Dean', th: 'คณบดี' }, [{ kind: 'role', roleId: 'dean', scope: 'case' }]),
    step('registrar', APPROVE, perm('grades.approve')),
  ], ['approve', 'return', 'reject'], true],
  [TYPES.appeal, { en: 'Grade appeal', th: 'คำร้องทบทวนเกรด' }, [step('teacher', { en: 'Teacher of the section', th: 'อาจารย์ผู้สอนกลุ่มเรียน' }, [{ kind: 'context', key: 'teachers' }], false)], ['approve', 'reject'], false],
  [TYPES.import, { en: 'Earlier results import', th: 'การนำเข้าผลการเรียนเดิม' }, [step('registrar', APPROVE, perm('grades.approve'))], ['approve', 'reject'], true],
];

function describe(c) {
  const p = c.payload || {};
  if (c.type === TYPES.sheet) {
    return [
      { key: 'sectionId', label: { en: 'Section', th: 'กลุ่มเรียน' }, value: String(p.sectionId || '') },
      { label: { en: 'Round', th: 'รอบที่ส่ง' }, value: String(p.round || '') },
      { label: { en: 'Students', th: 'จำนวนนักศึกษา' }, value: String(p.count || 0) },
    ];
  }
  return [
    { label: { en: 'Request', th: 'คำขอ' }, value: String(p.changeId || '') },
    { label: { en: 'Count', th: 'จำนวน' }, value: String(p.count || 0) },
  ];
}

function href(c, user) {
  if (c.type === TYPES.appeal) return user && user.id === c.subjectUserId ? '/grades' : `/grade-entry?appeal=${encodeURIComponent(String((c.payload || {}).changeId || ''))}`;
  return `/grade-office?case=${encodeURIComponent(c.id)}`;
}

function registerTypes(registry, flowFor) {
  const g = (db) => flowFor(db).grades;
  for (const [type, name, steps, actions, forceProof] of DEFS) {
    const sheet = type === TYPES.sheet;
    registry.registerType(type, {
      feature: 'grades',
      name,
      defaultSteps: steps,
      describe,
      href,
      actions,
      forceProof,
      requiredSteps: REQUIRED[type],
      guard: (c, opts) => (sheet ? g(opts.db).sheetGuard(c, opts) : g(opts.db).changeGuard(c, opts)),
      eligible: (c, user, { db, step = null }) => (sheet ? g(db).sheetEligible(c, user, step) : g(db).changeEligible(c, user, step)),
      hiddenFrom: (c, user, { db }) => Boolean(user) && (user.id === c.subjectUserId || user.id === c.createdBy) && g(db).rights.held(user),
      onDecided: (c, { db }) => (sheet ? g(db).sheetDecided(c) : g(db).changeDecided(c)),
    });
  }
}

const createGradeFlow = (deps) => createGradeService(deps);

module.exports = { registerTypes, createGradeFlow, TYPES, DEFS, REQUIRED };
