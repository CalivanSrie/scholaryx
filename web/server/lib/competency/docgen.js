'use strict';

const docgen = require('../docgen');
const { HttpError } = require('../http');

const FEATURE = 'competency';
const WORDS = {
  passed: { en: 'Passed', th: 'ผ่าน' },
  failed: { en: 'Not passed', th: 'ไม่ผ่าน' },
  sampleTest: { en: 'Sample test', th: 'การสอบตัวอย่าง' },
  samplePart: { en: 'Part 1', th: 'ส่วนที่ 1' },
};
const word = (key, lang) => docgen.pick(WORDS[key], lang);
const number = (v) => (v === null || v === undefined ? '-' : String(Math.round(Number(v) * 100) / 100));

function mayRead(access, viewer, subject) {
  if (!viewer || viewer.active === false || !subject || !subject.id) return false;
  if (viewer.id === subject.id) return true;
  if (!access || (typeof access.isHeld === 'function' && access.isHeld(viewer))) return false;
  return typeof access.can === 'function' && (access.can(viewer, 'competency.manage', subject) || access.can(viewer, 'competency.approve', subject));
}

docgen.registerReader(FEATURE, mayRead);

async function found(subject, opts) {
  if (!mayRead(opts.access, opts.viewer, subject)) throw new HttpError(403, 'docgen_competency_hidden');
  const id = opts.fields && typeof opts.fields.result_id === 'string' ? opts.fields.result_id : '';
  const svc = require('../approvals').flowFor(opts.db).competency;
  const got = svc ? await svc.resultFor(subject, id) : null;
  if (!got) throw new HttpError(404, 'not_found');
  return got;
}

docgen.registerSource('competency.test', {
  feature: FEATURE,
  describe: { en: 'Name of the competency test', th: 'ชื่อการสอบวัดสมรรถนะ' },
  resolve: async (subject, opts) => (opts.preview ? word('sampleTest', opts.lang) : docgen.pick((await found(subject, opts)).type.name, opts.lang)),
});

docgen.registerSource('competency.taken_on', {
  feature: FEATURE,
  describe: { en: 'Date of the competency test', th: 'วันที่สอบวัดสมรรถนะ' },
  resolve: async (subject, opts) => {
    if (opts.preview) return docgen.formatDate(new Date().toISOString(), opts.lang);
    return docgen.formatDate(`${(await found(subject, opts)).result.takenOn}T00:00:00Z`, opts.lang, 'UTC');
  },
});

docgen.registerSource('competency.total', {
  feature: FEATURE,
  describe: { en: 'Total score of the competency test', th: 'คะแนนรวมของการสอบวัดสมรรถนะ' },
  resolve: async (subject, opts) => {
    if (opts.preview) return '180 / 300';
    const { result, type } = await found(subject, opts);
    return `${number(result.total)} / ${type.parts.reduce((n, p) => n + p.max, 0)}`;
  },
});

docgen.registerSource('competency.result', {
  feature: FEATURE,
  describe: { en: 'Result of the competency test (passed or not)', th: 'ผลการสอบวัดสมรรถนะ (ผ่านหรือไม่ผ่าน)' },
  resolve: async (subject, opts) => (opts.preview ? word('passed', opts.lang) : word((await found(subject, opts)).result.passed ? 'passed' : 'failed', opts.lang)),
});

docgen.registerSource('competency.parts', {
  feature: FEATURE,
  kind: 'table',
  describe: { en: 'Scores of each part of the competency test', th: 'คะแนนแต่ละส่วนของการสอบวัดสมรรถนะ' },
  resolve: async (subject, opts) => {
    if (opts.preview) return { rows: [[word('samplePart', opts.lang), '60', '100']] };
    const { result, type } = await found(subject, opts);
    return { rows: type.parts.filter((p) => p.max > 0).map((p) => [docgen.pick(p.name, opts.lang), number((result.parts || {})[p.key]), String(p.max)]) };
  },
});

module.exports = { FEATURE };
