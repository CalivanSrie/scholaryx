'use strict';

/**
 * Notifications, worked out from what already happened (no separate table): for each person, the changes
 * other people made that concern them, newest first. Only "when did I last look" is stored (private folder).
 *   everyone   their own requests: status changes by staff, messages from staff, teachers' answers; announcements
 *   teachers   requests that wait for their signature
 *   staff      new and re-sent requests, and messages from students, in the faculties they cover
 * Screens turn `kind` into words (i18n); `href` is where to look.
 */

const path = require('node:path');
const { createPrivateStore } = require('../lib/private-store');
const { listFor: announcementsFor } = require('../lib/announcements');
const { realSteps } = require('./requests');

let noticeErrorAt = 0;

const DAYS = 30;
const MAX = 40;

const titleOf = (r) => (r.item && r.item.title) || null;

function register(route, ctx) {
  const { db, settings, access, features } = ctx;
  const seen = createPrivateStore(path.join(settings.privateDir, 'notifications-seen.json'));

  async function forUser(user) {
    const since = Date.now() - DAYS * 24 * 3600 * 1000;
    const recent = (at) => at && Date.parse(at) >= since;
    const requestsOn = features.on('requests');
    const signaturesOn = features.on('signatures');
    const parts = await Promise.all([
      ownPart(), signerPart(), staffPart(), newsPart(), flowPart(),
      ctx.protectedHolds ? [...ctx.protectedHolds.noticesFor(user, since)] : [],
      examPart(),
      ...(ctx.noticeSources || []).map((fn) => sourcePart(fn)),
    ]);
    const out = parts.flat();

    out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const lastSeen = seen.get(user.id) || null;
    const items = out.slice(0, MAX).map((n) => ({ ...n, unread: !lastSeen || Date.parse(n.at) > Date.parse(lastSeen) }));
    return { items, unread: items.filter((n) => n.unread).length, lastSeen };

    async function ownPart() {
      const out = [];
      // My own requests: what others did.
      for (const r of requestsOn ? await db.listRequests(user.id, {}) : []) {
        if (!recent(r.updatedAt)) continue;
        const base = { requestId: r.id, reference: r.reference, title: titleOf(r), href: `/status?open=${encodeURIComponent(r.id)}` };
        for (const e of realSteps(r.history)) {
          if (!e || !recent(e.at) || e.by === user.id) continue;
          if (e.type === 'message' && e.from === 'staff') out.push({ ...base, kind: 'message', at: e.at, who: e.byName || '', text: String(e.text || '').slice(0, 140) });
          else if (!e.type && e.by && e.status !== 'submitted') out.push({ ...base, kind: 'status', at: e.at, status: e.status, note: e.note || '' });
        }
        for (const s of signaturesOn ? r.signers || [] : []) {
          if (s.status !== 'waiting' && recent(s.at)) out.push({ ...base, kind: 'signed', at: s.at, who: s.name, decision: s.status });
        }
      }
      return out;
    }

    async function signerPart() {
      const out = [];
      // Teachers: asked to sign.
      if (!(signaturesOn && access.can(user, 'sign.requests') && typeof db.listRequestsForSigner === 'function')) return out;
      for (const r of await db.listRequestsForSigner(user.id)) {
        if (r.status === 'approved' || r.status === 'cancelled' || r.status === 'rejected') continue;
        for (const s of r.signers || []) {
          if (s.userId === user.id && s.status === 'waiting' && recent(s.addedAt)) {
            out.push({ kind: 'to_sign', at: s.addedAt, requestId: r.id, reference: r.reference, title: titleOf(r), who: (r.student && r.student.name) || '', href: '/sign' });
          }
        }
      }
      return out;
    }

    async function staffPart() {
      const out = [];
      // Staff: new and re-sent requests, messages from students.
      if (!(requestsOn && access.can(user, 'staff.requests'))) return out;
      const list = await db.listAllRequests({ limit: 100, orgUnits: access.scopeUnits(user, 'staff.requests') || undefined });
      for (const r of list) {
        if (!recent(r.updatedAt) || !access.inScope(user, r.student) || r.userId === user.id) continue;
        const base = { requestId: r.id, reference: r.reference, title: titleOf(r), who: (r.student && r.student.name) || '', href: `/staff?open=${encodeURIComponent(r.id)}` };
        for (const e of r.history || []) {
          if (!e || !recent(e.at)) continue;
          if (e.type === 'message' && e.from === 'student') out.push({ ...base, kind: 'student_message', at: e.at, text: String(e.text || '').slice(0, 140) });
          else if (!e.type && e.status === 'submitted') out.push({ ...base, kind: e.resubmitted ? 'resubmitted' : 'new_request', at: e.at });
        }
      }
      return out;
    }

    async function newsPart() {
      // Announcements for everyone.
      const list = features.on('announcements') ? await announcementsFor({ db, settings }, user, 10) : [];
      return list.filter((a) => recent(a.publishedAt)).map((a) => ({ kind: 'announcement', at: a.publishedAt, title: a.title, important: Boolean(a.important), href: `/announcements?id=${encodeURIComponent(a.id)}` }));
    }

    async function flowPart() {
      if (!(ctx.workflow && ctx.workflow.ready() && (!ctx.features || typeof ctx.features.on !== 'function' || ctx.features.on('workflow') !== false))) return [];
      return [...await ctx.workflow.notificationsFor(user, since)];
    }

    async function examPart() {
      return typeof ctx.examNotices === 'function' ? [...await ctx.examNotices(user, since)] : [];
    }

    async function sourcePart(fn) {
      try {
        return [...await fn(user, since)];
      } catch (err) {
        const now = Date.now();
        if (now - noticeErrorAt > 60000) {
          noticeErrorAt = now;
          console.error('[notifications] a notice source failed:', err && err.message);
        }
        return [];
      }
    }
  }

  ctx.noticesFor = forUser;

  const read = (list) => ({ ...list, unread: 0, items: list.items.map((n) => ({ ...n, unread: false })) });
  route('GET', '/api/notifications', async ({ user }) => {
    const list = await forUser(user);
    return ctx.demoGuard && ctx.demoGuard.adminReadOnly(user) ? read(list) : list;
  }, { feature: 'notifications' });

  // "I have looked": everything up to now counts as read.
  route('POST', '/api/notifications/seen', async ({ user }) => {
    seen.set(user.id, new Date().toISOString());
    return { ok: true };
  }, { feature: 'notifications' });
}

module.exports = { register };
