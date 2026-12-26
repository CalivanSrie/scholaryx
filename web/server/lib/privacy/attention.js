'use strict';

module.exports = function attention(svc) {
  const { db } = svc;

  svc.attentionFor = async (user) => {
    if (!svc.on() || !svc.rights.active(user)) return [];
    const n = await db.unackedNotice({ userId: user.id, audiences: svc.audiencesOf(user) });
    if (!n) return [];
    return [{
      kind: 'privacy_notice',
      id: n.id,
      title: { en: 'Please read the privacy notice', th: 'กรุณาอ่านประกาศความเป็นส่วนตัว' },
      href: '/privacy#notice',
      since: n.publishedAt,
    }];
  };

  svc.forget = (userId) => {
    if (!svc.ctx) return;
    try {
      require('../attention').forCtx(svc.ctx).forget(userId);
    } catch {
      return;
    }
  };
};
