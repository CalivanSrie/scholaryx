'use strict';

module.exports = function notices(svc) {
  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !svc.active(user)) return [];
    const latest = await svc.db.latestDataExport({ userId: user.id });
    if (!latest) return [];
    const after = (at) => Boolean(at) && (!Number.isFinite(since) || Date.parse(at) >= since);
    if (latest.status === 'ready' && after(latest.readyAt)) {
      return [{ kind: 'data_export_ready', at: latest.readyAt, href: '/privacy#export', title: { en: 'Your data is ready to download', th: 'ข้อมูลของท่านพร้อมให้ดาวน์โหลดแล้ว' } }];
    }
    if (latest.status === 'failed' && after(latest.updatedAt)) {
      return [{ kind: 'data_export_failed', at: latest.updatedAt, href: '/privacy#export', title: { en: 'Your data could not be prepared', th: 'เตรียมข้อมูลของท่านไม่สำเร็จ' } }];
    }
    return [];
  };
};
