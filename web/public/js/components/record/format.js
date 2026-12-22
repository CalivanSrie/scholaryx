import { api } from '../../core/api.js';
import { t, pick, alternate, getLang, enabledLanguages, formatDate } from '../../core/i18n.js';
import { shownPhone, yearToShown } from './logic.js';

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const eraOf = () => {
  const entry = enabledLanguages().find((l) => l.code === getLang());
  return entry && entry.era === 'BE' ? 'BE' : 'CE';
};

const canonical = (v) => {
  if (Array.isArray(v)) return v.map(canonical);
  if (isObj(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v === undefined ? null : v;
};

export const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export const empty = (v) => v === null || v === undefined || v === '' || (isObj(v) && !v.other && !v.typed && !v.th && !v.en && !v.abroad);

export const listNameOf = (f) => (f.type.startsWith('select:') ? f.type.slice(7) : f.type === 'yesno' ? 'yesno' : '');

export const groupOf = (f) => f.changeGroup;

export function buildModel(fields) {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const order = [];
  const groups = new Map();
  for (const f of fields) {
    const id = groupOf(f);
    if (!groups.has(id)) {
      groups.set(id, []);
      order.push(id);
    }
    groups.get(id).push(f);
  }
  const sorted = [...order.filter((id) => id !== 'sensitive'), ...order.filter((id) => id === 'sensitive')];
  return { fields, byKey, groups: sorted.map((id) => ({ id, fields: groups.get(id) })) };
}

export const groupTitle = (id) => t(`recpage.group.${id}`);

const geoCache = new Map();

export function geoItems(path) {
  if (!geoCache.has(path)) {
    geoCache.set(path, api(path).then((r) => r.items).catch(() => {
      geoCache.delete(path);
      return [];
    }));
  }
  return geoCache.get(path);
}

const geoName = (items, id) => {
  const hit = items.find((x) => String(x.id) === String(id));
  return hit ? pick(hit) : '';
};

async function placeText(f, value, values) {
  if (isObj(value)) return value.typed || '';
  const prefix = f.key.slice(0, f.key.lastIndexOf('.'));
  if (f.type === 'province') return geoName(await geoItems('/geo/th/provinces'), value);
  if (f.type === 'district') {
    const province = values[`${prefix}.province`];
    return province && !isObj(province) ? geoName(await geoItems(`/geo/th/provinces/${province}/districts`), value) : '';
  }
  const district = values[`${prefix}.district`];
  return district && !isObj(district) ? geoName(await geoItems(`/geo/th/districts/${district}/subdistricts`), value) : '';
}

export const lookupsOf = (data) => ({ lists: data.lists, retired: data.retired, yearEra: data.yearEra, phones: data.phoneCountries, labels: data.labels });

export async function valueText(f, value, { lists = {}, retired = {}, labels = {}, values = {}, yearEra = 'CE', phones } = {}) {
  if (labels[f.key]) return pick(labels[f.key]);
  if (empty(value)) return '';
  if (f.type === 'date') return formatDate(`${value}T12:00:00`);
  if (f.type === 'phone') return shownPhone(value, phones);
  if (f.year) return yearToShown(value, yearEra);
  if (f.type === 'province' || f.type === 'district' || f.type === 'subdistrict') return placeText(f, value, values);
  if (f.type === 'text2') return isObj(value) ? pick(value) : String(value);
  if (f.type === 'number') return Number.isInteger(value) ? String(value) : Number(value).toFixed(2);
  const list = listNameOf(f);
  if (list) {
    if (isObj(value) && value.other) return value.other;
    const hit = (lists[list] || []).find((x) => x.key === value) || (retired[list] || []).find((x) => x.key === value);
    return hit ? pick(hit.name) : String(value);
  }
  return String(value);
}

export function otherLanguageText(f, value) {
  return f.type === 'text2' && isObj(value) ? alternate(value) : '';
}

export const showsRow = (f, data, own) => {
  if (f.group === 'results') return !empty(data.record[f.key]);
  if (own) return true;
  return f.key in data.record || f.key in data.editable;
};

export function pendingFields(data) {
  return new Set(data.pending.flatMap((p) => p.fields));
}

export const dateIso = (y, m, d) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
