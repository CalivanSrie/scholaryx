'use strict';

const MAX = 20;

module.exports = function notices(svc) {
  svc.noticesFor = async (user, since) => {
    if (!svc.on() || svc.mode() === 'demo' || !svc.holds(user)) return [];
    const from = new Date(since).toISOString();
    const out = [];
    for (const r of svc.records.list()) {
      if (!r.ok && r.finishedAt && r.finishedAt > from) {
        out.push({
          kind: 'backup_failed', at: r.finishedAt, href: '/backups',
          title: { en: `A backup could not be made (${r.error || 'backup_failed'})`, th: `สำรองข้อมูลไม่สำเร็จ (${r.error || 'backup_failed'})` },
        });
      }
      if (r.test && !r.test.ok && r.test.at && r.test.at > from) {
        out.push({
          kind: 'backup_test_failed', at: r.test.at, href: '/backups',
          title: { en: `A test restore failed (${r.test.error || 'test_failed'})`, th: `ทดสอบการกู้คืนไม่ผ่าน (${r.test.error || 'test_failed'})` },
        });
      }
    }
    return out.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, MAX);
  };
};
