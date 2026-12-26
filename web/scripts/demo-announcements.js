'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/announcements');
const R = require('../server/lib/announcements/rules');
const BR = require('../server/lib/bookings/rules');
const AR = require('../server/lib/academics/rules');
const timeline = require('./lib/demo-timeline');

const WEEKS_SHOWN = 4;

const SAMPLES = [
  {
    key: 'demo-announcement-0001', important: true, requireAck: true, ackIn: 7, audience: { kind: 'everyone' },
    title: { en: 'New campus safety rules', th: 'ระเบียบความปลอดภัยในมหาวิทยาลัยฉบับใหม่' },
    body: { en: 'Please read the new safety rules for labs and workshops and acknowledge them by the date shown.', th: 'กรุณาอ่านระเบียบความปลอดภัยฉบับใหม่สำหรับห้องปฏิบัติการและโรงฝึกงาน แล้วกดรับทราบภายในวันที่กำหนด' },
  },
  {
    key: 'demo-announcement-0002', important: false, requireAck: false, audience: { kind: 'groups', roles: ['student'], unitIds: 'first-faculty' },
    title: { en: 'Registration for next term is open', th: 'เปิดลงทะเบียนเรียนภาคเรียนหน้าแล้ว' },
    body: { en: 'Check your study plan with your advisor before you send your registration.', th: 'การลงทะเบียนเรียนภาคเรียนหน้าเปิดแล้ว กรุณาตรวจแผนการเรียนกับอาจารย์ที่ปรึกษาก่อนยื่น' },
  },
  {
    key: 'demo-announcement-0003', important: true, requireAck: true, ackIn: 10, audience: { kind: 'groups', roles: ['teacher'], unitIds: 'all' },
    title: { en: 'Grade submission deadline', th: 'กำหนดส่งผลการเรียน' },
    body: { en: 'Please submit the grades of every section you teach before the deadline and acknowledge this notice.', th: 'กรุณาส่งผลการเรียนของทุกกลุ่มเรียนที่สอนก่อนวันครบกำหนด และกดรับทราบประกาศนี้' },
  },
  {
    key: 'demo-announcement-0004', important: false, requireAck: false, audience: { kind: 'everyone' },
    title: { en: 'The library is open until midnight during exams', th: 'ห้องสมุดเปิดถึงเที่ยงคืนช่วงสอบ' },
    body: { en: 'Bring your student card. The group study rooms can be booked online.', th: 'นำบัตรนักศึกษามาด้วย ห้องศึกษากลุ่มจองออนไลน์ได้' },
  },
  {
    key: 'demo-announcement-0005', important: false, requireAck: false, audience: { kind: 'groups', roles: ['student'], unitIds: 'all' },
    title: { en: 'Scholarship applications are open', th: 'เปิดรับสมัครทุนการศึกษาแล้ว' },
    body: { en: 'See the scholarship page for the conditions and the closing date.', th: 'ดูเงื่อนไขและวันปิดรับได้ที่หน้าทุนการศึกษา' },
  },
  {
    key: 'demo-announcement-0006', important: false, requireAck: false, audience: { kind: 'groups', roles: ['teacher'], unitIds: 'all' },
    title: { en: 'Call for community research proposals', th: 'เปิดรับข้อเสนอโครงการวิจัยเพื่อชุมชน' },
    body: { en: 'Send a short proposal to the research institute by the end of next month.', th: 'ส่งข้อเสนอโครงการฉบับย่อที่สถาบันวิจัยและพัฒนาภายในสิ้นเดือนหน้า' },
  },
];

function subtree(units, id) {
  const out = [id];
  for (let i = 0; i < out.length; i += 1) for (const u of units) if (u.parentId === out[i] && !out.includes(u.id)) out.push(u.id);
  return out;
}

async function fanOut(db, row) {
  let after = '';
  for (;;) {
    const ids = await db.announcementAudience({ audience: row.audience, afterId: after, limit: R.CHUNK });
    if (ids.length) await db.addAnnouncementPeople(row.id, ids);
    if (ids.length < R.CHUNK) break;
    after = ids[ids.length - 1];
  }
  return db.countAnnouncementPeople({ id: row.id });
}

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo announcements');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no targeted announcements.`);
  const units = await db.listOrgUnits();
  const top = units.find((u) => !u.parentId);
  if (!top) throw new Error('No organisation: start the server once first.');
  const faculty = units.find((u) => u.parentId === top.id && u.active !== false) || top;
  const today = BR.dayOf(Date.now(), AR.DEFAULT_SETTINGS.timezone);
  let added = 0;
  const weekly = timeline.posts().filter((p) => p.categories.includes(timeline.CATEGORY)).slice(-WEEKS_SHOWN)
    .map((p) => ({ key: p.key, at: p.at, important: false, requireAck: false, audience: { kind: 'everyone' }, title: p.title, body: p.summary }));
  for (const [i, s] of [...SAMPLES, ...weekly].entries()) {
    if ((await db.listSentAnnouncements({ idemKey: s.key, limit: 1 })).length) continue;
    const unitIds = s.audience.unitIds === 'all' ? subtree(units, top.id) : s.audience.unitIds === 'first-faculty' ? subtree(units, faculty.id) : [];
    const audience = R.readAudienceLoose({ ...s.audience, unitIds });
    const count = await db.countAnnouncementAudience({ audience });
    const fanned = audience.kind === 'groups' || s.requireAck;
    console.log(`  ${dry ? 'would add' : 'added'} "${s.title.en}" for ${count} account(s)${s.requireAck ? ', acknowledgement asked' : ''}`);
    added += 1;
    if (dry) continue;
    const row = await db.saveAnnouncement({
      id: `ann_${crypto.randomUUID()}`, title: s.title, body: s.body, important: s.important, publishedAt: new Date(s.at || Date.now() - (SAMPLES.length - i) * 3600e3).toISOString(),
      unitId: audience.kind === 'everyone' || s.audience.unitIds === 'all' ? top.id : faculty.id, audience, requireAck: s.requireAck,
      ackBy: s.requireAck ? R.addDays(today, s.ackIn) : null, expiresOn: R.addDays(today, 60), status: 'published', fanout: fanned ? 'pending' : 'none', fanoutAfter: '',
      audienceCount: count, createdBy: 'demo', editedAt: null, withdrawnBy: null, withdrawnAt: null, idemKey: s.key, idemHash: s.key,
    }, { expectedVersion: 0 });
    if (fanned) {
      const people = await fanOut(db, row);
      await db.saveAnnouncement({ ...row, fanout: 'done', fanoutAfter: '', audienceCount: people }, { expectedVersion: row.version });
    }
  }
  console.log(added ? `${added} sample announcement(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
