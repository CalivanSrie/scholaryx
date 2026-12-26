'use strict';

const { HttpError } = require('./http');
const P = require('./permissions');
const languages = require('./languages');

const ANY = Symbol('any');
const LANG = Symbol('lang');
const PROOF_KEYS = ['password', 'code'];
const { PRIVILEGED } = P;

const MENU_LINK = { name: LANG, url: ANY, children: [{ name: LANG, url: ANY, children: ANY }] };
const CONTACT_SHAPE = { intro: LANG, map: ANY, mapLink: ANY, categories: ANY };
const SITE_SHAPE = {
  folder: ANY,
  enabled: ANY,
  menu: [MENU_LINK],
  cta: { label: LANG, url: ANY },
  footer: { address: LANG, phone: ANY, email: ANY, links: [MENU_LINK] },
  slides: [{ file: ANY, alt: ANY, link: ANY, url: ANY, width: ANY, height: ANY, title: LANG, text: LANG }],
  contact: CONTACT_SHAPE,
};
const LANDING_BUTTON = { enabled: ANY, title: LANG, subtitle: LANG, url: ANY };
const LANDING_SHAPE = {
  enabled: ANY,
  hero: { title: LANG, subtitle: LANG, alt: LANG, link: ANY, banner: ANY, cover: ANY, aiPicture: ANY },
  buttons: { news: LANDING_BUTTON, programs: LANDING_BUTTON },
  social: Object.fromEntries(['facebook', 'x', 'youtube', 'instagram', 'tiktok', 'line'].map((k) => [k, { enabled: ANY, url: ANY }])),
  footer: { copyright: LANG },
  news: { enabled: ANY },
  programs: { list: [{ name: LANG, url: ANY }] },
};

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function unknownKeys(value, shape, prefix = '') {
  if (shape === ANY || value === undefined || value === null) return [];
  const at = (key) => (prefix ? `${prefix}.${key}` : String(key));
  if (Array.isArray(shape)) {
    if (!Array.isArray(value)) return [];
    return value.flatMap((item, i) => unknownKeys(item, shape[0], at(i)));
  }
  if (!isPlain(value)) return [];
  if (shape === LANG) return Object.keys(value).filter((k) => !languages.codes().includes(k)).map(at);
  const out = [];
  for (const key of Object.keys(value)) {
    if (!Object.prototype.hasOwnProperty.call(shape, key)) out.push(at(key));
    else out.push(...unknownKeys(value[key], shape[key], at(key)));
  }
  return out;
}

function rejectUnknown(body, shape, { code = 'invalid_settings', proof = true } = {}) {
  const full = proof ? { ...shape, ...Object.fromEntries(PROOF_KEYS.map((k) => [k, ANY])) } : shape;
  const bad = unknownKeys(body, full);
  if (!bad.length) return;
  const err = new HttpError(400, code);
  err.fields = Object.fromEntries(bad.slice(0, 20).map((k) => [k, 'unknown_setting']));
  throw err;
}

function unheld(access, user, permissions, scopeUnitId = null) {
  return [...new Set(permissions)].filter((k) => PRIVILEGED.has(k) && !access.holdsOver(user, k, scopeUnitId));
}

function refuseUnheld(missing, code = 'cannot_grant_unheld') {
  if (!missing.length) return;
  const err = new HttpError(403, code);
  err.detail = missing.join(', ');
  throw err;
}

function assertGrantable(access, user, permissions, scopeUnitId = null) {
  refuseUnheld(unheld(access, user, permissions, scopeUnitId));
}

function assertRolesGrantable(access, user, assignments) {
  refuseUnheld(access.unheldRights(user, assignments));
}

const holdsEveryRight = (access, user) => unheld(access, user, [...PRIVILEGED], access.tree().rootId).length === 0;

function assertHoldsEveryRight(access, user) {
  refuseUnheld(unheld(access, user, [...PRIVILEGED], access.tree().rootId), 'settings_need_all_rights');
}

function assertCanChangeRole(access, user, roleId) {
  const rights = [...access.rolePermissions(roleId)];
  const { rootId } = access.tree();
  const missing = roleId === 'admin' ? rights.filter((k) => !access.holdsOver(user, k, rootId)) : unheld(access, user, rights, rootId);
  refuseUnheld(missing, 'cannot_change_role_unheld');
}

async function assertUnitKeepsRights(db, access, user, id, patch) {
  if (!patch || typeof db.listUsers !== 'function') return;
  const next = access.whatIf({ units: access.tree().list.map((u) => (u.id === id ? { ...u, ...patch } : u)) });
  const known = access.tree().byId;
  const reach = (acc, person, k) => new Set(acc.scopesHeld(person, k).filter((s) => s !== null).flatMap((s) => [...acc.tree().descendants(s)]));
  const missing = new Set();
  for (const role of access.roles()) {
    const rights = [...access.rolePermissions(role.id)].filter((k) => PRIVILEGED.has(k) && !P.PROTECTED.has(k));
    if (!rights.length) continue;
    for (const holder of await db.listUsers({ roleId: role.id, limit: 1000000 })) {
      const live = { ...holder, active: true };
      for (const k of rights) {
        if (missing.has(k)) continue;
        const was = reach(access, live, k);
        if ([...reach(next, live, k)].some((u) => !was.has(u) && known.has(u) && !access.holdsOver(user, k, u))) missing.add(k);
      }
    }
  }
  refuseUnheld([...missing], 'unit_change_widens_rights');
}

function assertCanManage(access, user, target) {
  if (access.canManageAccount(user, target)) return;
  throw new HttpError(403, access.holdsAdminRights(target) && !access.can(user, 'admin.roles') ? 'admin_roles_only' : 'cannot_manage_unheld');
}

module.exports = { ANY, LANG, PROOF_KEYS, SITE_SHAPE, CONTACT_SHAPE, LANDING_SHAPE, PRIVILEGED, unknownKeys, rejectUnknown, unheld, assertGrantable, assertRolesGrantable, assertCanManage, holdsEveryRight, assertHoldsEveryRight, assertCanChangeRole, assertUnitKeepsRights };
