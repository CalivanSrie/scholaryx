'use strict';

module.exports = function notices(svc) {
  const { db } = svc;
  const DAY = 864e5;

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || svc.mode() === 'demo' || !svc.holds(user)) return [];
    const from = Number.isFinite(Date.parse(since)) ? Date.parse(since) : Number(since) || 0;
    const now = svc.clock();
    const out = [];
    const today = svc.today();
    const soon = svc.addDays(today, svc.WARN_DAYS);
    for (const k of await db.listApiKeys({ statuses: ['active'], limit: 200 })) {
      if (!k.expiresOn || k.expiresOn < today || k.expiresOn > soon) continue;
      const at = Date.parse(`${k.expiresOn}T00:00:00Z`) - svc.WARN_DAYS * DAY;
      if (at < from || at > now) continue;
      out.push({
        kind: 'integrations_key_expiring', at: new Date(at).toISOString(), href: '/integrations#keys',
        title: { en: `API key ${k.prefix} stops working on ${k.expiresOn}`, th: `คีย์ API ${k.prefix} จะใช้ไม่ได้ตั้งแต่ ${k.expiresOn}` },
      });
    }
    if (svc.webhooksOn()) {
      for (const w of await db.listWebhooks({ statuses: ['disabled'] })) {
        const at = Date.parse(w.disabledAt || '');
        if (!Number.isFinite(at) || at < from) continue;
        out.push({
          kind: 'integrations_webhook_disabled', at: new Date(at).toISOString(), href: '/integrations#webhooks',
          title: { en: 'A webhook was switched off after 20 failed deliveries in a row', th: 'webhook ถูกปิดหลังส่งไม่สำเร็จติดต่อกัน 20 ครั้ง' },
        });
      }
    }
    return out.slice(0, 20);
  };
};
