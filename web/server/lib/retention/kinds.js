'use strict';

const { countUnused, removeUnused } = require('../unused-files');

const KEY = /^[a-z][A-Za-z0-9]{2,39}$/;
const DELETE = 'delete';
const ANONYMISE = 'anonymise';
const ACTIONS = new Set([DELETE, ANONYMISE]);
const KINDS = new Map();

const whole = (n) => Number.isInteger(n) && n >= 1 && n <= 3650;

function defineKind({ key, feature, name, minDays, maxDays, defaultDays, action, methods = [], ready = null, count, purge }) {
  if (typeof key !== 'string' || !KEY.test(key)) throw new Error(`retention: bad kind "${key}"`);
  if (KINDS.has(key)) throw new Error(`retention: kind "${key}" is already set`);
  if (typeof feature !== 'string' || !feature) throw new Error(`retention: kind "${key}" needs a feature`);
  if (!name || typeof name.en !== 'string' || typeof name.th !== 'string' || !name.en || !name.th) throw new Error(`retention: kind "${key}" needs an English and a Thai name`);
  if (![minDays, maxDays, defaultDays].every(whole) || minDays > defaultDays || defaultDays > maxDays) throw new Error(`retention: kind "${key}" needs whole days with min <= default <= max`);
  if (!ACTIONS.has(action)) throw new Error(`retention: kind "${key}" needs action delete or anonymise`);
  if (!Array.isArray(methods) || !methods.length || methods.some((m) => typeof m !== 'string' || !m)) throw new Error(`retention: kind "${key}" needs its adapter methods`);
  if (typeof count !== 'function' || typeof purge !== 'function') throw new Error(`retention: kind "${key}" needs count and purge`);
  if (ready !== null && typeof ready !== 'function') throw new Error(`retention: kind "${key}" ready must be a function`);
  const kind = Object.freeze({
    key, feature, name: Object.freeze({ en: name.en, th: name.th }), minDays, maxDays, defaultDays, action, methods: Object.freeze([...methods]), ready, count, purge,
  });
  KINDS.set(key, kind);
  return kind;
}

const list = () => [...KINDS.values()];
const get = (key) => (typeof key === 'string' && KINDS.has(key) ? KINDS.get(key) : null);

function issueFiles(ctx) {
  if (!ctx || !ctx.uploads || !ctx.uploads.dir) return null;
  return require('../issues').forCtx(ctx).files || null;
}

function placesWithFiles(ctx) {
  if (!ctx || !ctx.uploads || !ctx.uploads.dir) return [];
  const flows = require('../approvals').attach(ctx);
  return ['transfer', 'integrity', 'thesis'].map((key) => flows[key]).filter((x) => x && x.on() && x.kept).map((x) => x.kept);
}

defineKind({
  key: 'signIns', feature: 'signInStats', name: { en: 'Sign-in history', th: 'ประวัติการเข้าสู่ระบบ' }, minDays: 30, maxDays: 730, defaultDays: 180, action: DELETE,
  methods: ['countSignInsBefore', 'purgeSignInsBefore'],
  count: ({ db, before }) => db.countSignInsBefore({ before }),
  purge: ({ db, before, limit }) => db.purgeSignInsBefore({ before, limit }),
});
defineKind({
  key: 'gradeViews', feature: 'grades', name: { en: 'Who viewed grades', th: 'ประวัติผู้เปิดดูผลการเรียน' }, minDays: 365, maxDays: 3650, defaultDays: 730, action: DELETE,
  methods: ['countGradeViewsBefore', 'deleteGradeViewsBefore'],
  count: ({ db, before }) => db.countGradeViewsBefore({ before }),
  purge: ({ db, before, limit }) => db.deleteGradeViewsBefore({ before, limit }),
});
defineKind({
  key: 'recordViews', feature: 'studentRecords', name: { en: 'Who viewed student records', th: 'ประวัติผู้เปิดดูระเบียนนักศึกษา' }, minDays: 365, maxDays: 3650, defaultDays: 730, action: DELETE,
  methods: ['countRecordViewsBefore', 'deleteRecordViewsBefore'],
  count: ({ db, before }) => db.countRecordViewsBefore({ before }),
  purge: ({ db, before, limit }) => db.deleteRecordViewsBefore({ before, limit }),
});
defineKind({
  key: 'dataAccess', feature: 'accessLog', name: { en: 'Personal data access log', th: 'บันทึกการเข้าถึงข้อมูลส่วนบุคคล' }, minDays: 365, maxDays: 3650, defaultDays: 730, action: DELETE,
  methods: ['countDataAccessBefore', 'deleteDataAccessBefore'],
  count: ({ db, before }) => db.countDataAccessBefore({ before }),
  purge: ({ db, before, limit }) => db.deleteDataAccessBefore({ before, limit }),
});
defineKind({
  key: 'classListViews', feature: 'classLists', name: { en: 'Who viewed class lists', th: 'ประวัติผู้เปิดดูรายชื่อนักศึกษา' }, minDays: 365, maxDays: 3650, defaultDays: 730, action: DELETE,
  methods: ['countClassListViewsBefore', 'deleteClassListViewsBefore'],
  count: ({ db, before }) => db.countClassListViewsBefore({ before }),
  purge: ({ db, before, limit }) => db.deleteClassListViewsBefore({ before, limit }),
});
defineKind({
  key: 'assistViews', feature: 'assistance', name: { en: 'Who viewed requests for special assistance', th: 'ประวัติผู้เปิดดูคำขอความช่วยเหลือพิเศษ' }, minDays: 365, maxDays: 3650, defaultDays: 730, action: DELETE,
  methods: ['countAssistViewsBefore', 'deleteAssistViewsBefore'],
  count: ({ db, before }) => db.countAssistViewsBefore({ before }),
  purge: ({ db, before, limit }) => db.deleteAssistViewsBefore({ before, limit }),
});
defineKind({
  key: 'integrityViews', feature: 'integrity', name: { en: 'Who viewed academic integrity cases', th: 'ประวัติผู้เปิดดูกรณีความซื่อสัตย์ทางวิชาการ' }, minDays: 365, maxDays: 3650, defaultDays: 730, action: DELETE,
  methods: ['countIntegrityViewsBefore', 'deleteIntegrityViewsBefore'],
  count: ({ db, before }) => db.countIntegrityViewsBefore({ before }),
  purge: ({ db, before, limit }) => db.deleteIntegrityViewsBefore({ before, limit }),
});
defineKind({
  key: 'announcementPeople', feature: 'announcements',
  name: { en: 'Read and acknowledgement marks of ended announcements', th: 'สถานะการอ่านและการรับทราบของประกาศที่หมดอายุหรือถอนแล้ว' }, minDays: 90, maxDays: 1825, defaultDays: 365, action: DELETE,
  methods: ['countAnnouncementPeopleBefore', 'deleteAnnouncementPeopleBefore'],
  count: ({ db, before, day }) => db.countAnnouncementPeopleBefore({ before, day }),
  purge: ({ db, before, day, limit }) => db.deleteAnnouncementPeopleBefore({ before, day, limit }),
});
defineKind({
  key: 'metricSnapshots', feature: 'execDashboard', name: { en: 'Dashboard history', th: 'ประวัติตัวเลขบนแดชบอร์ด' }, minDays: 90, maxDays: 1825, defaultDays: 730, action: DELETE,
  methods: ['countMetricSnapshotsBefore', 'deleteMetricSnapshotsBefore'],
  count: ({ db, day }) => db.countMetricSnapshotsBefore({ day }),
  purge: ({ db, day, limit }) => db.deleteMetricSnapshotsBefore({ day, limit }),
});
defineKind({
  key: 'apiCalls', feature: 'integrations', name: { en: 'API call log', th: 'บันทึกการเรียกใช้ API' }, minDays: 30, maxDays: 365, defaultDays: 90, action: DELETE,
  methods: ['countApiCallsBefore', 'deleteApiCallsBefore'],
  count: ({ db, before }) => db.countApiCallsBefore({ before }),
  purge: ({ db, before, limit }) => db.deleteApiCallsBefore({ before, limit }),
});
defineKind({
  key: 'webhookDeliveries', feature: 'integrations', name: { en: 'Webhook deliveries', th: 'บันทึกการส่ง webhook' }, minDays: 7, maxDays: 90, defaultDays: 30, action: DELETE,
  methods: ['countWebhookDeliveriesBefore', 'deleteWebhookDeliveriesBefore'],
  count: ({ db, before }) => db.countWebhookDeliveriesBefore({ before }),
  purge: ({ db, before, limit }) => db.deleteWebhookDeliveriesBefore({ before, limit }),
});
defineKind({
  key: 'calendarFeedsRevoked', feature: 'calendarFeeds', name: { en: 'Stopped calendar links', th: 'ลิงก์ปฏิทินที่หยุดใช้แล้ว' }, minDays: 30, maxDays: 365, defaultDays: 90, action: DELETE,
  methods: ['countRevokedCalendarFeedsBefore', 'deleteRevokedCalendarFeedsBefore'],
  count: ({ db, before }) => db.countRevokedCalendarFeedsBefore({ before }),
  purge: ({ db, before, limit }) => db.deleteRevokedCalendarFeedsBefore({ before, limit }),
});
defineKind({
  key: 'feedbackNamed', feature: 'feedback', name: { en: 'Sender of named feedback that is closed', th: 'ผู้ส่งข้อเสนอแนะแบบระบุชื่อที่ปิดเรื่องแล้ว' }, minDays: 365, maxDays: 3650, defaultDays: 1825, action: ANONYMISE,
  methods: ['countFeedbackNamedBefore', 'anonymiseFeedbackBefore'],
  count: ({ db, day }) => db.countFeedbackNamedBefore({ day }),
  purge: ({ db, day, limit }) => db.anonymiseFeedbackBefore({ day, limit }),
});
defineKind({
  key: 'issuePhotos', feature: 'issues', name: { en: 'Photos of closed problem reports', th: 'รูปภาพของรายงานปัญหาที่ปิดแล้ว' }, minDays: 90, maxDays: 1825, defaultDays: 365, action: DELETE,
  methods: ['countIssuePhotosClosedBefore', 'issuePhotosClosedBefore', 'clearIssuePhotos'],
  ready: (ctx) => Boolean(issueFiles(ctx)),
  count: ({ db, before }) => db.countIssuePhotosClosedBefore({ before }),
  purge: async ({ db, before, limit, ctx }) => {
    const files = issueFiles(ctx);
    if (!files) {
      const err = new Error('issue photo files are not available');
      err.code = 'files_unavailable';
      throw err;
    }
    const found = await db.issuePhotosClosedBefore({ before, limit });
    for (const item of found) for (const f of item.files) await files.remove(f.owner, f.id);
    return found.length ? db.clearIssuePhotos({ issueIds: found.map((i) => i.issueId), before }) : 0;
  },
});
defineKind({
  key: 'privacyRequestsClosed', feature: 'privacy', name: { en: 'Texts of closed privacy requests', th: 'ข้อความของคำขอเรื่องข้อมูลส่วนบุคคลที่ปิดแล้ว' }, minDays: 1095, maxDays: 3650, defaultDays: 1825, action: ANONYMISE,
  methods: ['countPrivacyRequestsBefore', 'anonymisePrivacyRequestsBefore'],
  count: ({ db, before, day }) => db.countPrivacyRequestsBefore({ before, day }),
  purge: ({ db, before, day, limit }) => db.anonymisePrivacyRequestsBefore({ before, day, limit }),
});
defineKind({
  key: 'siteMessages', feature: 'messages', name: { en: 'Sender details of answered or closed messages from the public pages', th: 'ชื่อและช่องทางติดต่อของผู้ส่งข้อความจากหน้าเว็บสาธารณะที่ตอบหรือปิดแล้ว' },
  minDays: 90, maxDays: 3650, defaultDays: 365, action: ANONYMISE,
  methods: ['countMessageSendersBefore', 'anonymiseMessageSendersBefore'],
  count: ({ db, before }) => db.countMessageSendersBefore({ before }),
  purge: ({ db, before, limit }) => db.anonymiseMessageSendersBefore({ before, limit }),
});
defineKind({
  key: 'unusedFiles', feature: 'retention',
  name: { en: 'Files sent for credit transfer, theses and integrity cases that no request or case uses', th: 'ไฟล์ที่ส่งไว้สำหรับการเทียบโอน วิทยานิพนธ์ และกรณีความซื่อสัตย์ทางวิชาการ แต่ไม่มีคำขอหรือกรณีใดใช้' },
  minDays: 7, maxDays: 365, defaultDays: 30, action: DELETE,
  methods: ['findUserByLogin'],
  ready: (ctx) => placesWithFiles(ctx).length > 0,
  count: async ({ before, ctx }) => {
    let n = 0;
    for (const place of placesWithFiles(ctx)) n += await countUnused({ ...place, before: Date.parse(before) });
    return n;
  },
  purge: async ({ before, limit, ctx }) => {
    let n = 0;
    for (const place of placesWithFiles(ctx)) if (n < limit) n += await removeUnused({ ...place, before: Date.parse(before), limit: limit - n });
    return n;
  },
});

module.exports = { defineKind, list, get, KINDS };
