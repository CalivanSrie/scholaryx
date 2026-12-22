'use strict';

const K = require('./kinds');

module.exports = function notices(svc) {
  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !svc.holds(user)) return [];
    const keys = svc.liveKinds().map((k) => k.key);
    if (!keys.length) return [];
    const runs = await svc.db.listRetentionRuns({ keys, ok: false, since: new Date(since).toISOString(), limit: 20 });
    return runs.map((r) => {
      const name = K.get(r.key).name;
      return {
        kind: 'retention_failed', at: r.at, href: '/privacy-office#retention',
        title: { en: `Data retention: ${name.en} could not be cleared today`, th: `ระยะเวลาเก็บข้อมูล: ล้าง${name.th}ไม่สำเร็จในวันนี้` },
      };
    });
  };
};
