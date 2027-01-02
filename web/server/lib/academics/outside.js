// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const DUTIES = [['grades', 'grades.enter'], ['attendance', 'attendance.take'], ['assignments', 'assignments.teach']];

function dutiesOutside({ access, features = null }, user, section) {
  if (!user || !section || !(section.teacherIds || []).includes(user.id)) return [];
  if (typeof access.isHeld === 'function' && access.isHeld(user)) return [];
  const on = (key) => !features || typeof features.on !== 'function' || features.on(key);
  const place = { unitId: section.unitId || '' };
  return DUTIES.filter(([key, right]) => on(key) && access.can(user, right) && !access.can(user, right, place)).map(([key]) => key);
}

function unitNameOf(access, section) {
  const tree = access.tree();
  const unit = tree.byId.get(section.unitId) || tree.byId.get(tree.rootId);
  return unit ? unit.name : null;
}

module.exports = { dutiesOutside, unitNameOf };
