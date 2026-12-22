'use strict';

const { lockedMode } = require('./site-mode');

function demoPassOn(ctx) {
  if (!ctx || ctx.siteMode !== 'demo' || lockedMode() !== 'demo') return false;
  if (!ctx.demoGuard || typeof ctx.demoGuard.isProtected !== 'function') return false;
  return Boolean(ctx.features) && ctx.features.on('twoFactor');
}

function needsDemoPass(ctx, user) {
  if (!demoPassOn(ctx) || !user || user.active === false) return false;
  if (!ctx.demoGuard.isProtected(user)) return false;
  if (user.twoFactor && user.twoFactor.enabled) return false;
  const { access } = ctx;
  return access.roleIdsOf(user).some((id) => access.roleTwoFactor(id));
}

module.exports = { demoPassOn, needsDemoPass };
