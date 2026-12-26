'use strict';

module.exports = function attention(svc) {
  const { db } = svc;
  const textOf = (title, lang) => {
    const t = title && typeof title === 'object' ? title : {};
    return String(t[lang] || t[lang === 'en' ? 'th' : 'en'] || '').slice(0, 150);
  };

  svc.attentionFor = async (user) => {
    if (!svc.on() || !svc.rights.active(user)) return [];
    const list = await db.unackedFor({ userId: user.id, today: svc.today() });
    return list.map((a) => ({
      kind: 'announcement_ack',
      id: a.id,
      title: { en: `Please read and acknowledge: ${textOf(a.title, 'en')}`, th: `กรุณาอ่านและกดรับทราบ: ${textOf(a.title, 'th')}` },
      href: `/announcements?id=${encodeURIComponent(a.id)}`,
      since: a.publishedAt,
    }));
  };
};
