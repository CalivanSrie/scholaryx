'use strict';

const KEY = /^[a-z][a-z0-9_.]{2,39}$/;
const AUDIENCES = ['everyone', 'students', 'staff'];
const SYSTEM = new Map();

function usePurpose({ key, feature, name, description, given, href, audience = 'everyone' }) {
  if (typeof key !== 'string' || !KEY.test(key)) throw new Error(`privacy: bad purpose key "${key}"`);
  if (SYSTEM.has(key)) return SYSTEM.get(key);
  if (typeof feature !== 'string' || !feature) throw new Error(`privacy: purpose "${key}" needs a feature`);
  for (const part of [name, description]) if (!part || typeof part.en !== 'string' || !part.en || typeof part.th !== 'string' || !part.th) throw new Error(`privacy: purpose "${key}" needs English and Thai texts`);
  if (typeof given !== 'function') throw new Error(`privacy: purpose "${key}" needs a given() reader`);
  if (typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//') || href.length > 300) throw new Error(`privacy: purpose "${key}" needs a site path`);
  if (!AUDIENCES.includes(audience)) throw new Error(`privacy: purpose "${key}" has a bad audience`);
  const p = Object.freeze({
    key, feature, href, audience, given, source: 'system',
    name: Object.freeze({ en: name.en, th: name.th }), description: Object.freeze({ en: description.en, th: description.th }),
  });
  SYSTEM.set(key, p);
  return p;
}

const systemPurposes = () => [...SYSTEM.values()];
const systemPurpose = (key) => SYSTEM.get(key) || null;

usePurpose({
  key: 'records.sensitive',
  feature: 'studentRecords',
  audience: 'students',
  href: '/record',
  name: { en: 'Sensitive data in your student record', th: 'ข้อมูลอ่อนไหวในระเบียนประวัตินักศึกษา' },
  description: {
    en: 'Health, disability and other sensitive details you choose to keep in your student record. You give or withdraw this consent on your record page.',
    th: 'ข้อมูลสุขภาพ ความพิการ และข้อมูลอ่อนไหวอื่นที่ท่านเลือกเก็บไว้ในระเบียนประวัติ ท่านให้หรือถอนความยินยอมนี้ได้ที่หน้าระเบียนประวัติ',
  },
  given: async (ctx, user) => {
    const vault = require('../vault');
    if (!vault.hasKey('records') || !ctx || !ctx.db || typeof ctx.db.getStudentRecord !== 'function') return null;
    const { recordOf } = require('../records/store');
    const { consentView } = require('../records/consent');
    const view = consentView(recordOf(await ctx.db.getStudentRecord(user.id), user));
    return { given: view.sensitive === true, at: view.at || null };
  },
});

module.exports = { usePurpose, systemPurposes, systemPurpose, KEY, AUDIENCES };
