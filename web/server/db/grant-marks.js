'use strict';

const crypto = require('node:crypto');

const newRightId = () => crypto.randomBytes(12).toString('base64url');
const scopeOf = (v) => (v === undefined || v === null || v === '' ? null : String(v));

function freshRightIds(permissions) {
  const out = {};
  for (const k of Array.isArray(permissions) ? permissions : []) if (typeof k === 'string') out[k] = newRightId();
  return out;
}

function nextRightIds(oldPermissions, oldIds, newPermissions) {
  const had = new Set(Array.isArray(oldPermissions) ? oldPermissions : []);
  const ids = oldIds && typeof oldIds === 'object' && !Array.isArray(oldIds) ? oldIds : null;
  const out = {};
  for (const k of Array.isArray(newPermissions) ? newPermissions : []) {
    if (typeof k !== 'string') continue;
    if (had.has(k)) out[k] = ids ? (typeof ids[k] === 'string' ? ids[k] : newRightId()) : '';
    else out[k] = newRightId();
  }
  return out;
}

function cleanConfirmed(list) {
  return (Array.isArray(list) ? list : [])
    .filter((c) => c && typeof c === 'object' && typeof c.roleId === 'string' && typeof c.right === 'string' && typeof c.token === 'string')
    .map((c) => ({
      roleId: c.roleId, scopeUnitId: scopeOf(c.scopeUnitId), right: c.right, token: c.token, how: String(c.how || ''),
      by: String(c.by || ''), caseId: String(c.caseId || ''), at: String(c.at || ''),
    }));
}

function keepConfirmed(list, roles) {
  const held = new Set((Array.isArray(roles) ? roles : []).filter(Boolean).map((a) => `${a.roleId}|${scopeOf(a.scopeUnitId)}`));
  return cleanConfirmed(list).filter((c) => held.has(`${c.roleId}|${c.scopeUnitId}`));
}

module.exports = { freshRightIds, nextRightIds, cleanConfirmed, keepConfirmed, newRightId };
