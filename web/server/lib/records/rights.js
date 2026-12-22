'use strict';

const F = require('./fields');

const ALL = new Set(F.CLASSES);

const isActive = (u) => Boolean(u) && u.active !== false;
const targetOf = (student) => ({ orgUnitId: (student && student.orgUnitId) || '' });

function hasRecord(access, user) {
  return isActive(user) && access.is.student(user);
}

function classesFor(access, viewer, student) {
  const out = new Set();
  if (!isActive(viewer) || !student) return out;
  if (viewer.id === student.id) return access.isHeld && access.isHeld(viewer) ? out : new Set(ALL);
  const at = targetOf(student);
  const has = (p) => access.can(viewer, p, at);
  if (has('records.view')) {
    out.add('education');
    out.add('results');
    if (has('records.manage')) {
      out.add('contact');
      out.add('family');
    }
    if (has('records.sensitive')) {
      out.add('sensitive');
      out.add('income');
    }
  }
  if (has('records.income')) {
    out.add('education');
    out.add('income');
  }
  return out;
}

const isAdvisor = (access, viewer, student) => isActive(viewer) && Boolean(student) && Boolean(student.advisorId) && student.advisorId === viewer.id
  && student.advisorRecords === viewer.id && access.is.teacher(viewer) && !(typeof access.isHeld === 'function' && access.isHeld(viewer));

function visibleKeys(access, viewer, student) {
  const classes = classesFor(access, viewer, student);
  const advisor = viewer && student && viewer.id !== student.id && isAdvisor(access, viewer, student);
  if (advisor) {
    classes.add('education');
    classes.add('results');
  }
  const keys = new Set(F.FIELDS.filter((f) => classes.has(f.cls)).map((f) => f.key));
  if (advisor) for (const k of F.ADVISOR_KEYS) keys.add(k);
  return keys;
}

const canOpen = (access, viewer, student) => hasRecord(access, student) && visibleKeys(access, viewer, student).size > 0;

function studentEditable(f) {
  return f.edit === 'D' || f.edit === 'S';
}

function staffEditable(access, viewer, student) {
  if (!viewer || !student || viewer.id === student.id || !access.can(viewer, 'records.manage', targetOf(student))) return new Set();
  const seen = visibleKeys(access, viewer, student);
  return new Set(F.FIELDS.filter((f) => !f.source && f.edit !== 'C' && seen.has(f.key)).map((f) => f.key));
}

module.exports = { classesFor, visibleKeys, canOpen, hasRecord, isAdvisor, studentEditable, staffEditable, targetOf };
