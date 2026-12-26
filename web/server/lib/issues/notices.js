'use strict';

const R = require('./rules');

const WORDS = {
  new: { en: 'received', th: 'รับเรื่องแล้ว' },
  assigned: { en: 'assigned', th: 'มอบหมายแล้ว' },
  in_progress: { en: 'in progress', th: 'กำลังดำเนินการ' },
  waiting: { en: 'waiting', th: 'รอดำเนินการ' },
  resolved: { en: 'resolved', th: 'แก้ไขแล้ว' },
  closed: { en: 'closed', th: 'ปิดเรื่อง' },
  rejected: { en: 'not accepted', th: 'ไม่รับเรื่อง' },
};
const PAGE = 50;

module.exports = function notices(svc) {
  const { db } = svc;

  const updates = async (user, from) => {
    const mine = await db.listIssues({ reporterId: user.id, updatedSince: from, limit: PAGE });
    if (!mine.length) return [];
    const byId = new Map(mine.map((i) => [i.id, i]));
    const events = await db.listIssueEvents({ issueIds: mine.map((i) => i.id), internal: false, what: ['status', 'comment'], since: from, limit: 200 });
    return events.filter((e) => e.by !== user.id).map((e) => {
      const i = byId.get(e.issueId);
      const word = e.what === 'status' ? WORDS[e.to] || { en: e.to, th: e.to } : { en: 'new reply', th: 'มีข้อความตอบกลับ' };
      return { kind: 'issue_update', at: e.at, href: `/issues?id=${encodeURIComponent(i.id)}`, title: { en: `Problem report ${i.ref}: ${word.en}`, th: `แจ้งปัญหา ${i.ref}: ${word.th}` } };
    });
  };

  const handling = async (user, from) => {
    const out = [];
    const scope = svc.scopeOf(user, ['issues.handle']);
    if (Array.isArray(scope) && !scope.length) return out;
    const base = scope ? { unitIds: scope } : {};
    const fresh = await db.countIssues({ ...base, status: 'new', from });
    const [newest] = fresh ? await db.listIssues({ ...base, status: 'new', from, limit: 1 }) : [];
    if (newest) {
      out.push({
        kind: 'issue_new', at: newest.createdAt, href: '/issues-office?status=new',
        title: { en: `${fresh} new problem report${fresh === 1 ? '' : 's'}`, th: `เรื่องแจ้งปัญหาใหม่ ${fresh} เรื่อง` },
      });
    }
    const mine = await db.listIssues({ ...base, assigneeId: user.id, status: R.OPEN, updatedSince: from, limit: PAGE });
    if (mine.length) {
      const byId = new Map(mine.map((i) => [i.id, i]));
      for (const e of await db.listIssueEvents({ issueIds: mine.map((i) => i.id), what: 'assigned', since: from, limit: 200 })) {
        if (e.to !== user.id || e.by === user.id) continue;
        const i = byId.get(e.issueId);
        out.push({ kind: 'issue_assigned', at: e.at, href: `/issues-office?id=${encodeURIComponent(i.id)}`, title: { en: `Problem report ${i.ref} was assigned to you`, th: `มอบหมายเรื่องแจ้งปัญหา ${i.ref} ให้ท่าน` } });
      }
    }
    const now = svc.clock();
    const late = await db.countIssues({ ...base, overdueAt: new Date(now).toISOString() });
    const day = Date.parse(svc.instantOf(svc.today()));
    if (late && day >= Date.parse(from)) {
      out.push({
        kind: 'issues_overdue', at: new Date(day).toISOString(), href: '/issues-office?overdue=1',
        title: { en: `${late} problem report${late === 1 ? ' is' : 's are'} overdue`, th: `เรื่องแจ้งปัญหาเกินกำหนด ${late} เรื่อง` },
      });
    }
    return out;
  };

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !user || !svc.rights.active(user)) return [];
    const from = new Date(since).toISOString();
    const out = await updates(user, from);
    if (svc.rights.handlesAny(user)) out.push(...await handling(user, from));
    return out;
  };
};
