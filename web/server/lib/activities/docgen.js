'use strict';

const docgen = require('../docgen');
const { HttpError } = require('../http');

const FEATURE = 'activities';
const SAMPLE = { en: [['2026-01-10', 'Open day volunteers', 'Volunteering', '4:00']], th: [['2026-01-10', 'อาสาวันเปิดบ้าน', 'จิตอาสาและบำเพ็ญประโยชน์', '4:00']] };
const SAMPLE_BY = { en: [['Volunteering', '4:00']], th: [['จิตอาสาและบำเพ็ญประโยชน์', '4:00']] };

function mayRead(access, viewer, subject) {
  if (!viewer || viewer.active === false || !subject || !subject.id) return false;
  if (viewer.id === subject.id) return true;
  if (!access || (typeof access.isHeld === 'function' && access.isHeld(viewer))) return false;
  return typeof access.can === 'function' && access.can(viewer, 'activities.manage', { unitId: subject.orgUnitId || '' }) === true;
}

docgen.registerReader(FEATURE, mayRead);

const serviceOf = (db) => require('../approvals').flowFor(db).activities;

async function found(subject, opts) {
  if (!mayRead(opts.access, opts.viewer, subject)) throw new HttpError(403, 'docgen_activities_hidden');
  const svc = serviceOf(opts.db);
  if (!svc || !svc.on()) throw new HttpError(404, 'not_found');
  return svc.docRows(subject, opts.lang);
}

docgen.registerSource('activities.table', {
  feature: FEATURE,
  kind: 'table',
  describe: { en: 'Counted activities with date, name, category and time', th: 'กิจกรรมที่นับชั่วโมงพร้อมวันที่ ชื่อ ประเภท และเวลา' },
  resolve: async (subject, opts) => {
    if (opts.preview) return { rows: SAMPLE[opts.lang] || SAMPLE.en };
    return { rows: (await found(subject, opts)).rows };
  },
});

docgen.registerSource('activities.total', {
  feature: FEATURE,
  describe: { en: 'Total activity time as hours:minutes', th: 'เวลากิจกรรมรวมเป็นชั่วโมง:นาที' },
  resolve: async (subject, opts) => (opts.preview ? '4:00' : (await found(subject, opts)).totals.time),
});

docgen.registerSource('activities.by_category', {
  feature: FEATURE,
  kind: 'table',
  describe: { en: 'Activity time by category', th: 'เวลากิจกรรมแยกตามประเภท' },
  resolve: async (subject, opts) => {
    if (opts.preview) return { rows: SAMPLE_BY[opts.lang] || SAMPLE_BY.en };
    const { totals } = await found(subject, opts);
    const svc = serviceOf(opts.db);
    return { rows: totals.byCategory.map((c) => [svc.categoryLabel(c.category, opts.lang), c.time]) };
  },
});

docgen.registerSource('activities.as_of', {
  feature: FEATURE,
  describe: { en: 'Date of the latest counted activity record', th: 'วันที่ของบันทึกกิจกรรมล่าสุด' },
  resolve: async (subject, opts) => {
    if (opts.preview) return docgen.formatDate(new Date().toISOString(), opts.lang);
    const { lastAt } = await found(subject, opts);
    return lastAt ? docgen.formatDate(lastAt, opts.lang) : '';
  },
});

module.exports = { FEATURE, mayRead };
