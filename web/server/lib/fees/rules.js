'use strict';

const money = require('../money');
const L = require('./ledger');

const CODE = /^[A-Z0-9][A-Z0-9._-]{1,19}$/;
const KINDS = ['tuition', 'registration', 'graduation', 'document', 'other'];
const STUDY = ['GD', 'SU', 'AU'];
const SEED = [
  { code: 'REG', kind: 'tuition', name: { en: 'Registration and tuition fee', th: 'ค่าลงทะเบียนและค่าบำรุงการศึกษา' } },
  { code: 'GRAD', kind: 'graduation', name: { en: 'Graduation registration fee', th: 'ค่าขึ้นทะเบียนบัณฑิตและขอสำเร็จการศึกษา' } },
  { code: 'TR-TH', kind: 'document', name: { en: 'Transcript in Thai', th: 'ใบรายงานผลการศึกษาภาษาไทย' } },
  { code: 'TR-EN', kind: 'document', name: { en: 'Transcript in English', th: 'ใบรายงานผลการศึกษาภาษาอังกฤษ' } },
];

module.exports = function rules(svc) {
  const { db } = svc;

  svc.pubItem = (x) => ({ id: x.id, unitId: x.unitId, code: x.code, name: x.name, kind: x.kind, defaultSatang: x.defaultSatang, active: x.active, version: x.version });
  svc.pubRule = (r) => ({
    id: r.id, termId: r.termId, itemId: r.itemId, unitId: r.unitId, per: r.per, amountSatang: r.amountSatang, studyTypes: r.studyTypes, admitYears: r.admitYears, dueOn: r.dueOn, active: r.active, version: r.version,
  });

  svc.seed = async () => {
    const saved = (svc.settingsOf('feesSetup', { done: false }, (v) => ({ done: v.done === true }))).done;
    if (saved || !svc.on()) return false;
    const root = svc.tree().rootId;
    const now = svc.nowIso();
    for (const s of SEED) {
      if ((await db.listFeeItems({ q: s.code, limit: 20 })).some((x) => x.code.toLowerCase() === s.code.toLowerCase())) continue;
      try {
        await db.saveFeeItem({ id: svc.derivedId('fi_', `seed|${s.code}`), unitId: root, code: s.code, name: s.name, kind: s.kind, defaultSatang: 0, active: false, createdBy: 'system', createdAt: now, updatedBy: 'system', updatedAt: now });
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
    svc.saveSettings('feesSetup', { done: true });
    return true;
  };

  const manageScope = (user, unitId) => svc.unitScope(user, ['fees.manage'], unitId);
  const readScope = (user, unitId) => svc.unitScope(user, svc.rights.RIGHTS, unitId);

  svc.listItems = async (user, query) => {
    if (!svc.rights.anyRight(user)) throw svc.fail(403, 'forbidden');
    const { limit, offset } = svc.pageOf(query);
    const filter = {};
    const kind = svc.get(query, 'kind');
    if (KINDS.includes(kind)) filter.kind = kind;
    const active = svc.get(query, 'active');
    if (active === 'true' || active === 'false') filter.active = active === 'true';
    const q = svc.text(svc.get(query, 'q'), 40);
    if (q) filter.q = q;
    const unitId = svc.get(query, 'unitId');
    if (unitId) {
      readScope(user, unitId);
      filter.unitIds = svc.tree().ancestors(unitId);
    } else {
      const scope = svc.scopeOf(user, svc.rights.RIGHTS);
      if (scope !== null) {
        const tree = svc.tree();
        const seen = new Set();
        for (const id of scope) for (const up of tree.ancestors(id)) seen.add(up);
        filter.unitIds = [...seen];
      }
    }
    const [items, total] = await Promise.all([db.listFeeItems({ ...filter, limit, offset }), db.countFeeItems(filter)]);
    return { items: items.map((x) => ({ ...svc.pubItem(x), editable: svc.rights.manages(user, x.unitId) })), total };
  };

  function readItem(body, cur) {
    const fields = {};
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : cur ? cur.code : '';
    if (!CODE.test(code)) fields.code = 'invalid';
    const name = body.name !== undefined ? body.name : cur ? cur.name : null;
    const en = name && typeof name === 'object' ? svc.text(name.en, 121) : '';
    const th = name && typeof name === 'object' ? svc.text(name.th, 121) : '';
    if (!en || Array.from(en).length > 120) fields['name.en'] = en ? 'too_long' : 'required';
    if (Array.from(th).length > 120) fields['name.th'] = 'too_long';
    const kind = body.kind !== undefined ? body.kind : cur ? cur.kind : '';
    if (!KINDS.includes(kind)) fields.kind = 'invalid';
    const amount = body.defaultSatang !== undefined ? body.defaultSatang : cur ? cur.defaultSatang : 0;
    if (!money.isAmount(amount)) fields.defaultSatang = 'invalid';
    const active = body.active !== undefined ? body.active : cur ? cur.active : true;
    if (typeof active !== 'boolean') fields.active = 'invalid';
    const unitId = body.unitId !== undefined ? body.unitId : cur ? cur.unitId : '';
    if (typeof unitId !== 'string' || !svc.tree().byId.has(unitId)) fields.unitId = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { code, name: { en, th }, kind, defaultSatang: amount, active, unitId };
  }

  svc.saveItem = async (user, id, given) => {
    const body = svc.plainBody(given);
    svc.onlyKeys(body, ['code', 'name', 'kind', 'defaultSatang', 'active', 'unitId', 'version', 'idemKey']);
    let cur = null;
    if (id) {
      cur = svc.idOf('item', id) ? await db.getFeeItem(id) : null;
      if (!cur || !svc.rights.manages(user, cur.unitId)) throw svc.fail(404, 'not_found');
      if (svc.versionOf(body) !== cur.version) throw svc.fail(409, 'item_changed');
    }
    const x = readItem(body, cur);
    if (!svc.rights.manages(user, x.unitId)) throw svc.fail(svc.rights.anyRight(user) ? 404 : 403, svc.rights.anyRight(user) ? 'not_found' : 'forbidden');
    const now = svc.nowIso();
    let newId = null;
    if (!cur) {
      const { key } = svc.idem(body);
      newId = svc.derivedId('fi_', `item|${user.id}|${key}`);
      const had = await db.getFeeItem(newId);
      if (had) {
        if (L.stableHash(svc.pubItem({ ...had, id: '', version: 0 })) !== L.stableHash(svc.pubItem({ ...x, id: '', version: 0 }))) throw svc.fail(409, 'idempotency_mismatch');
        return { item: svc.pubItem(had) };
      }
    }
    let saved;
    try {
      saved = await db.saveFeeItem({ ...(cur || {}), ...x, id: cur ? cur.id : newId, createdBy: cur ? cur.createdBy : user.id, createdAt: cur ? cur.createdAt : now, updatedBy: user.id, updatedAt: now },
        { expectedVersion: cur ? cur.version : 0 });
    } catch (err) {
      throw svc.mapConflict(err, { code: 'code_taken', version: 'item_changed', amount: 'item_changed' });
    }
    svc.audit({ action: 'fee_item_saved', name: `${saved.id} ${saved.code}` }, user);
    return { item: svc.pubItem(saved) };
  };

  svc.listRules = async (user, query) => {
    if (!svc.rights.holds(user, 'fees.manage')) throw svc.fail(403, 'forbidden');
    const { limit, offset } = svc.pageOf(query);
    const filter = {};
    const termId = svc.termOf(query);
    if (termId) filter.termId = termId;
    const itemId = svc.get(query, 'itemId');
    if (itemId) filter.itemId = svc.idOf('item', itemId) || 'none';
    const scope = manageScope(user, svc.get(query, 'unitId'));
    if (scope) filter.unitIds = scope;
    const [items, total] = await Promise.all([db.listFeeRules({ ...filter, limit, offset }), db.countFeeRules(filter)]);
    return { items: items.map(svc.pubRule), total };
  };

  svc.itemFor = (item, unitId) => {
    const tree = svc.tree();
    return !item.unitId || tree.ancestors(tree.byId.has(unitId) ? unitId : tree.rootId).includes(item.unitId);
  };

  async function readRule(body, cur) {
    const fields = {};
    const pick = (k, d) => (body[k] !== undefined ? body[k] : cur ? cur[k] : d);
    const termId = pick('termId', '');
    if (typeof termId !== 'string' || !(await svc.termById(termId))) fields.termId = 'invalid';
    const itemId = pick('itemId', '');
    const item = svc.idOf('item', itemId) ? await db.getFeeItem(itemId) : null;
    if (!item) fields.itemId = 'invalid';
    const unitId = pick('unitId', '');
    if (typeof unitId !== 'string' || !svc.tree().byId.has(unitId)) fields.unitId = 'invalid';
    else if (item && !(cur && cur.itemId === itemId && cur.unitId === unitId) && !svc.itemFor(item, unitId)) fields.itemId = 'invalid';
    const per = pick('per', 'term');
    if (!['term', 'credit'].includes(per)) fields.per = 'invalid';
    const amountSatang = pick('amountSatang', null);
    if (!money.isAmount(amountSatang) || amountSatang <= 0) fields.amountSatang = 'invalid';
    const studyTypes = pick('studyTypes', []);
    if (!Array.isArray(studyTypes) || studyTypes.some((s) => !STUDY.includes(s)) || new Set(studyTypes).size !== studyTypes.length || (per === 'credit' && !studyTypes.length)) fields.studyTypes = 'invalid';
    const admitYears = pick('admitYears', []);
    if (!Array.isArray(admitYears) || admitYears.length > 20 || admitYears.some((y) => !Number.isInteger(y) || y < 1900 || y > 2700)) fields.admitYears = 'invalid';
    const dueOn = pick('dueOn', null);
    if (dueOn !== null && !svc.validDate(dueOn)) fields.dueOn = 'invalid';
    const active = pick('active', true);
    if (typeof active !== 'boolean') fields.active = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { termId, itemId, unitId, per, amountSatang, studyTypes: per === 'credit' ? STUDY.filter((s) => studyTypes.includes(s)) : [], admitYears: [...new Set(admitYears)].sort(), dueOn, active };
  }

  svc.saveRule = async (user, id, given) => {
    const body = svc.plainBody(given);
    svc.onlyKeys(body, ['termId', 'itemId', 'unitId', 'per', 'amountSatang', 'studyTypes', 'admitYears', 'dueOn', 'active', 'version', 'idemKey']);
    if (!svc.rights.holds(user, 'fees.manage')) throw svc.fail(403, 'forbidden');
    let cur = null;
    if (id) {
      cur = svc.idOf('rule', id) ? await db.getFeeRule(id) : null;
      if (!cur || !svc.rights.manages(user, cur.unitId)) throw svc.fail(404, 'not_found');
      if (svc.versionOf(body) !== cur.version) throw svc.fail(409, 'rule_changed');
    }
    const x = await readRule(body, cur);
    if (!svc.rights.manages(user, x.unitId)) throw svc.fail(404, 'not_found');
    const now = svc.nowIso();
    let newId = null;
    if (!cur) {
      const { key } = svc.idem(body);
      newId = svc.derivedId('fr_', `rule|${user.id}|${key}`);
      const had = await db.getFeeRule(newId);
      if (had) {
        if (L.stableHash(svc.pubRule({ ...had, id: '', version: 0 })) !== L.stableHash(svc.pubRule({ ...x, id: '', version: 0 }))) throw svc.fail(409, 'idempotency_mismatch');
        return { rule: svc.pubRule(had) };
      }
    }
    let saved;
    try {
      saved = await db.saveFeeRule({ ...(cur || {}), ...x, id: cur ? cur.id : newId, createdBy: cur ? cur.createdBy : user.id, createdAt: cur ? cur.createdAt : now, updatedAt: now }, { expectedVersion: cur ? cur.version : 0 });
    } catch (err) {
      throw svc.mapConflict(err, { '*': 'rule_changed' });
    }
    svc.audit({ action: 'fee_rule_saved', name: `${saved.id} ${saved.termId}` }, user);
    return { rule: svc.pubRule(saved) };
  };
};

module.exports.KINDS = KINDS;
module.exports.STUDY = STUDY;
