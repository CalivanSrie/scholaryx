'use strict';

const R = require('./rules');

module.exports = function companies(svc) {
  const { db } = svc;

  svc.companyOf = async (id) => (typeof id === 'string' && R.COMPANY_ID.test(id) ? db.getInternCompany(id) : null);
  svc.companyRef = (c) => (c ? { id: c.id, name: c.name, city: (c.address && c.address.city) || '', country: c.country, website: c.website || null, status: c.status } : null);
  svc.pubCompany = (c) => (c ? {
    id: c.id, name: c.name, registrationNo: c.registrationNo || '', country: c.country, address: c.address || {}, website: c.website || null, contact: c.contact || {}, status: c.status,
    version: c.version, createdAt: c.createdAt, updatedAt: c.updatedAt,
  } : null);
  svc.companiesOf = async (ids) => {
    const list = [...new Set(ids.filter(Boolean))];
    const out = new Map();
    for (let i = 0; i < list.length; i += 500) for (const c of await db.listInternCompanies({ ids: list.slice(i, i + 500), limit: 500 })) out.set(c.id, c);
    return out;
  };

  const bilingual = (v, max, fields, at, required = true) => {
    const x = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    const en = svc.text(x.en, max);
    const th = svc.text(x.th, max);
    if (required && !en) fields[`${at}.en`] = 'required';
    return { en, th: th || en };
  };
  svc.bilingual = bilingual;

  svc.readContact = (v, fields, at, { nameRequired = false, title = false } = {}) => {
    const x = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    const name = svc.text(x.name, 120);
    const email = svc.text(x.email, 120).toLowerCase();
    const phone = svc.text(x.phone, 20).replace(/[\s-]/g, '');
    if (nameRequired && !name) fields[`${at}.name`] = 'required';
    if (email && !R.EMAIL.test(email)) fields[`${at}.email`] = 'invalid';
    if (phone && !R.PHONE.test(phone)) fields[`${at}.phone`] = 'invalid';
    return { name, ...(title ? { title: svc.text(x.title, 120) } : {}), email, phone };
  };

  svc.readCompany = (given, fields, at = 'company') => {
    const g = given && typeof given === 'object' && !Array.isArray(given) ? given : {};
    const name = bilingual(g.name, 160, fields, `${at}.name`);
    const registrationNo = svc.text(g.registrationNo, 40);
    const country = typeof g.country === 'string' ? g.country.trim().toUpperCase() : '';
    if (!R.COUNTRY.test(country)) fields[`${at}.country`] = 'invalid';
    const a = g.address && typeof g.address === 'object' && !Array.isArray(g.address) ? g.address : {};
    const address = { country, region: svc.text(a.region, 120), city: svc.text(a.city, 120), postalCode: svc.text(a.postalCode, 20), line1: svc.text(a.line1, 120), line2: svc.text(a.line2, 120) };
    if (!address.city) fields[`${at}.address.city`] = 'required';
    let website = null;
    if (g.website !== undefined && g.website !== null && g.website !== '') {
      const w = svc.text(g.website, 300);
      let ok = false;
      try {
        const u = new URL(w);
        ok = u.protocol === 'https:' && Boolean(u.hostname) && !u.username && !u.password;
      } catch {
        ok = false;
      }
      if (ok) website = w;
      else fields[`${at}.website`] = 'invalid';
    }
    const contact = svc.readContact(g.contact, fields, `${at}.contact`);
    return { name, registrationNo, country, address, website, contact };
  };

  const saveCompany = async (row, expectedVersion) => {
    try {
      return await db.saveInternCompany(row, { expectedVersion });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'registration') throw svc.fail(409, 'registration_taken');
      if (svc.conflict(err) && err.field === 'idem') throw svc.fail(409, 'idempotency_mismatch');
      if (svc.conflict(err)) throw svc.fail(409, 'company_changed');
      throw err;
    }
  };
  svc.saveCompany = saveCompany;

  svc.studentCompanies = async (user, query) => {
    if (!svc.rights.student(user)) throw svc.fail(404, 'not_found');
    const { limit, offset } = svc.pageOf(query);
    const country = svc.get(query, 'country').toUpperCase();
    const filter = { status: 'active', q: svc.text(svc.get(query, 'q'), 60), ...(R.COUNTRY.test(country) ? { country } : {}) };
    const [list, total] = await Promise.all([db.listInternCompanies({ ...filter, limit, offset }), db.countInternCompanies(filter)]);
    return { items: list.map((c) => ({ id: c.id, name: c.name, city: (c.address && c.address.city) || '', country: c.country, website: c.website || null })), total };
  };

  svc.officeCompanies = async (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const { limit, offset } = svc.pageOf(query);
    const status = svc.get(query, 'status');
    const country = svc.get(query, 'country').toUpperCase();
    const filter = { status: ['active', 'inactive'].includes(status) ? status : ['active', 'inactive'], q: svc.text(svc.get(query, 'q'), 60), ...(R.COUNTRY.test(country) ? { country } : {}) };
    const [list, total] = await Promise.all([db.listInternCompanies({ ...filter, limit, offset }), db.countInternCompanies(filter)]);
    return { items: list.map(svc.pubCompany), total };
  };

  svc.createCompany = async (user, body) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const given = svc.bodyOf(body);
    const idem = svc.idemOf(given);
    const [hit] = await db.listInternCompanies({ idemKey: idem.key, limit: 1 });
    if (svc.idemHit(hit, idem.hash, user.id, (c) => c.createdBy)) return { company: svc.pubCompany(hit), repeated: true };
    const fields = {};
    const x = svc.readCompany(given, fields, 'company');
    const status = given.status === undefined ? 'active' : given.status;
    if (!['active', 'inactive'].includes(status)) fields.status = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    let saved;
    try {
      saved = await saveCompany({ ...x, status, proposedBy: null, idemKey: idem.key, idemHash: idem.hash, createdBy: user.id, updatedBy: user.id }, 0);
    } catch (err) {
      if (err && ['idempotency_mismatch', 'registration_taken'].includes(err.code)) {
        const [first] = await db.listInternCompanies({ idemKey: idem.key, limit: 1 });
        if (svc.idemHit(first, idem.hash, user.id, (c) => c.createdBy)) return { company: svc.pubCompany(first), repeated: true };
      }
      throw err;
    }
    svc.audit({ action: 'intern_company_saved', name: saved.id }, user);
    return { company: svc.pubCompany(saved) };
  };

  svc.updateCompany = async (user, id, body) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const cur = await svc.companyOf(id);
    if (!cur || cur.status === 'proposed') throw svc.fail(404, 'not_found');
    const given = svc.bodyOf(body);
    if (svc.versionOf(given) !== cur.version) throw svc.fail(409, 'company_changed');
    const fields = {};
    const x = svc.readCompany(given, fields, 'company');
    const status = given.status === undefined ? cur.status : given.status;
    if (!['active', 'inactive'].includes(status)) fields.status = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const saved = await saveCompany({ ...cur, ...x, status, updatedBy: user.id }, cur.version);
    svc.audit({ action: 'intern_company_saved', name: saved.id }, user);
    return { company: svc.pubCompany(saved) };
  };
};
