import { api } from '../core/api.js';
import { pick, t } from '../core/i18n.js';

const cache = { org: null, roles: null };

function loadOnce(key, path, force) {
  if (!cache[key] || force) {
    const pending = api(path);
    cache[key] = pending;
    pending.catch(() => {
      if (cache[key] === pending) cache[key] = null;
    });
  }
  return cache[key];
}

export const loadOrg = (force = false) => loadOnce('org', '/admin/org-units', force);
export const loadRoles = (force = false) => loadOnce('roles', '/admin/roles', force);

export const unitName = (u) => (u ? pick(u.name) || u.code : '');
export const roleName = (r) => (r ? pick(r.name) || r.id : '');

export function unitTree(units) {
  const byParent = new Map();
  for (const u of units) {
    const key = u.parentId || '';
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(u);
  }
  for (const list of byParent.values()) list.sort((a, b) => (a.sort || 0) - (b.sort || 0) || unitName(a).localeCompare(unitName(b)));
  return byParent;
}

export function flatUnits(units) {
  const byParent = unitTree(units);
  const out = [];
  const walk = (parentId, depth) => {
    for (const u of byParent.get(parentId) || []) {
      out.push({ unit: u, depth });
      walk(u.id, depth + 1);
    }
  };
  walk('', 0);
  return out;
}

export const unitOption = ({ unit, depth }) => `${' '.repeat(depth)}${unitName(unit)}${unit.active === false ? ` (${t('admin.org.off')})` : ''}`;
