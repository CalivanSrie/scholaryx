'use strict';

const { TOPIC_KEY, clean } = require('./rules');

const STANDARD_TOPICS = [
  { key: 'teaching', name: { en: 'Teaching and courses', th: 'การเรียนการสอนและรายวิชา' }, active: true },
  { key: 'services', name: { en: 'Student services', th: 'บริการนักศึกษา' }, active: true },
  { key: 'facilities', name: { en: 'Buildings and facilities', th: 'อาคารและสิ่งอำนวยความสะดวก' }, active: true },
  { key: 'it', name: { en: 'IT and systems', th: 'ไอทีและระบบ' }, active: true },
  { key: 'website', name: { en: 'Website', th: 'เว็บไซต์' }, active: true },
  { key: 'other', name: { en: 'Other', th: 'อื่น ๆ' }, active: true },
];
const DEFAULTS = { allowAnonymous: true, dailyLimit: 5, topics: STANDARD_TOPICS };
const SETUP_KEY = 'feedbackSetup';
const NAME_MAX = 60;
const TOPICS_MAX = 20;
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const name = (v) => Array.from(clean(v)).slice(0, NAME_MAX + 1).join('');

function readSettings(given, base = DEFAULTS) {
  const fail = (fields) => {
    const err = new Error('invalid_fields');
    err.fields = fields;
    return err;
  };
  if (!isPlain(given)) throw fail({ settings: 'invalid' });
  const out = { allowAnonymous: base.allowAnonymous, dailyLimit: base.dailyLimit, topics: base.topics.map((t) => ({ ...t, name: { ...t.name } })) };
  const fields = {};
  for (const k of Object.keys(given)) if (!(k in DEFAULTS)) fields[k] = 'unknown_setting';
  if (given.allowAnonymous !== undefined) {
    if (typeof given.allowAnonymous !== 'boolean') fields.allowAnonymous = 'invalid';
    else out.allowAnonymous = given.allowAnonymous;
  }
  if (given.dailyLimit !== undefined) {
    if (!Number.isInteger(given.dailyLimit) || given.dailyLimit < 1 || given.dailyLimit > 20) fields.dailyLimit = 'invalid';
    else out.dailyLimit = given.dailyLimit;
  }
  if (given.topics !== undefined) {
    if (!Array.isArray(given.topics) || given.topics.length < 1 || given.topics.length > TOPICS_MAX) fields.topics = 'invalid';
    else {
      const topics = [];
      given.topics.forEach((t, i) => {
        const at = `topics.${i}`;
        if (!isPlain(t)) {
          fields[at] = 'invalid';
          return;
        }
        for (const k of Object.keys(t)) if (!['key', 'name', 'active'].includes(k)) fields[`${at}.${k}`] = 'unknown_setting';
        const key = typeof t.key === 'string' ? t.key : '';
        if (!TOPIC_KEY.test(key) || topics.some((x) => x.key === key)) fields[`${at}.key`] = 'invalid';
        const en = name(isPlain(t.name) ? t.name.en : '');
        const th = name(isPlain(t.name) ? t.name.th : '');
        if (!en) fields[`${at}.name`] = 'text_required';
        else if (Array.from(en).length > NAME_MAX || Array.from(th).length > NAME_MAX) fields[`${at}.name`] = 'too_long';
        if (t.active !== undefined && typeof t.active !== 'boolean') fields[`${at}.active`] = 'invalid';
        topics.push({ key, name: { en, th: th || en }, active: t.active !== false });
      });
      if (!Object.keys(fields).some((k) => k.startsWith('topics')) && !topics.some((t) => t.active)) fields.topics = 'active_required';
      if (!Object.keys(fields).some((k) => k.startsWith('topics'))) out.topics = topics;
    }
  }
  if (Object.keys(fields).length) throw fail(fields);
  return out;
}

module.exports = { DEFAULTS, STANDARD_TOPICS, SETUP_KEY, readSettings };
