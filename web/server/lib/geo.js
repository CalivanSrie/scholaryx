'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, '..', '..', 'data', 'geo', 'th-divisions.json');

let loaded = null;

function build(raw) {
  const provinces = raw.provinces.map(([id, th, en]) => ({ id, th, en }));
  const districts = raw.districts.map(([id, th, en, provinceId]) => ({ id, th, en, provinceId }));
  const subdistricts = raw.subdistricts.map(([id, th, en, districtId, postcodes]) => ({ id, th, en, districtId, postcodes }));
  const provinceById = new Map(provinces.map((p) => [p.id, p]));
  const districtById = new Map(districts.map((d) => [d.id, d]));
  const subdistrictById = new Map(subdistricts.map((s) => [s.id, s]));
  const districtsOf = new Map();
  const subdistrictsOf = new Map();
  const byPostcode = new Map();
  for (const d of districts) {
    if (!districtsOf.has(d.provinceId)) districtsOf.set(d.provinceId, []);
    districtsOf.get(d.provinceId).push(d);
  }
  for (const s of subdistricts) {
    if (!subdistrictsOf.has(s.districtId)) subdistrictsOf.set(s.districtId, []);
    subdistrictsOf.get(s.districtId).push(s);
    for (const code of s.postcodes) {
      if (!byPostcode.has(code)) byPostcode.set(code, []);
      byPostcode.get(code).push(s);
    }
  }
  const sorted = (list) => list.sort((a, b) => a.th.localeCompare(b.th, 'th'));
  provinces.sort((a, b) => a.th.localeCompare(b.th, 'th'));
  for (const list of districtsOf.values()) sorted(list);
  for (const list of subdistrictsOf.values()) sorted(list);
  return { version: String(raw.version), provinces, districts, subdistricts, provinceById, districtById, subdistrictById, districtsOf, subdistrictsOf, byPostcode };
}

function data() {
  if (!loaded) loaded = build(JSON.parse(fs.readFileSync(FILE, 'utf8')));
  return loaded;
}

const toId = (id) => (/^\d{1,6}$/.test(String(id)) ? Number(id) : null);
const publicName = (x) => ({ id: x.id, th: x.th, en: x.en });
const publicSub = (x) => ({ id: x.id, th: x.th, en: x.en, postcodes: x.postcodes });

const version = () => data().version;
const provinces = () => data().provinces;
const province = (id) => data().provinceById.get(toId(id)) || null;
const district = (id) => data().districtById.get(toId(id)) || null;
const subdistrict = (id) => data().subdistrictById.get(toId(id)) || null;

function districtsOf(provinceId) {
  const id = toId(provinceId);
  return id !== null && data().provinceById.has(id) ? data().districtsOf.get(id) || [] : null;
}

function subdistrictsOf(districtId) {
  const id = toId(districtId);
  return id !== null && data().districtById.has(id) ? data().subdistrictsOf.get(id) || [] : null;
}

function search(level, text, limit = 20) {
  const list = { province: data().provinces, district: data().districts, subdistrict: data().subdistricts }[level];
  const q = String(text || '').trim().toLowerCase();
  if (!list || !q) return [];
  const max = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const out = [];
  for (const item of list) {
    if (item.th.startsWith(q) || item.en.toLowerCase().startsWith(q)) {
      out.push(item);
      if (out.length >= max) break;
    }
  }
  return out;
}

function byPostcode(code) {
  const key = String(code || '').trim();
  const list = /^\d{5}$/.test(key) ? data().byPostcode.get(key) : null;
  return (list || []).map((s) => {
    const d = data().districtById.get(s.districtId);
    return { subdistrict: s, district: d, province: data().provinceById.get(d.provinceId) };
  });
}

module.exports = { version, provinces, province, district, subdistrict, districtsOf, subdistrictsOf, search, byPostcode, publicName, publicSub, counts: () => ({ provinces: data().provinces.length, districts: data().districts.length, subdistricts: data().subdistricts.length }) };
