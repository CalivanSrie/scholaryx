'use strict';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const isStudent = (user) => Boolean(user) && access.is.student(user);
  const over = (user, right, unitId) => active(user) && access.can(user, right, { unitId: unitId || '' });
  const notOwn = (user, application) => !application || application.studentId !== user.id;
  const manages = (user, call, application = null) => Boolean(call) && over(user, 'scholarships.manage', call.unitId) && notOwn(user, application);
  const reviews = (user, call, application = null) => Boolean(call) && over(user, 'scholarships.review', call.unitId) && (call.committeeIds || []).includes(user.id) && notOwn(user, application);
  const awards = (user, call, application = null) => Boolean(call) && over(user, 'scholarships.award', call.unitId) && notOwn(user, application);
  const office = (user, call, application = null) => manages(user, call, application) || reviews(user, call, application) || awards(user, call, application);
  const any = (user, right) => active(user) && access.can(user, right);
  const managesAny = (user) => any(user, 'scholarships.manage');
  const awardsAny = (user) => any(user, 'scholarships.award');
  const reviewsAny = (user) => any(user, 'scholarships.review');
  const managesRoot = (user) => active(user) && access.can(user, 'scholarships.manage', { unitId: access.tree().rootId });
  const managesUnit = (user, unitId) => over(user, 'scholarships.manage', unitId);
  const mayReview = (user, unitId) => Boolean(user) && user.active !== false && access.can(user, 'scholarships.review', { unitId: unitId || '' });
  const chainOf = (unitId) => {
    const tree = access.tree();
    return unitId && tree.byId.has(unitId) ? tree.ancestors(unitId) : [];
  };
  return { held, active, isStudent, manages, reviews, awards, office, managesAny, awardsAny, reviewsAny, managesRoot, managesUnit, mayReview, chainOf };
}

module.exports = { createRights };
