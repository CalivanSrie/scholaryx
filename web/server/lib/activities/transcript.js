'use strict';

const crypto = require('node:crypto');
const R = require('./rules');
const { formatDate } = require('../languages');

const PAGE = 500;
const MAX_ROWS = 5000;
const TEMPLATE = 'activity_transcript';

module.exports = function transcript(svc) {
  const { db } = svc;

  const categoryName = (key) => {
    const c = svc.categoryOf(key);
    return c ? { en: c.name.en, th: c.name.th || c.name.en } : { en: key, th: key };
  };
  svc.categoryLabel = (key, lang) => {
    const n = categoryName(key);
    return lang === 'th' ? n.th : n.en;
  };

  async function itemsOf(rows) {
    const actIds = rows.map((h) => h.activityId).filter(Boolean);
    const claimIds = rows.map((h) => h.claimId).filter(Boolean);
    const acts = await svc.activityList(actIds);
    const claims = new Map();
    for (let i = 0; i < claimIds.length; i += PAGE) for (const c of await db.listActivityClaims({ ids: claimIds.slice(i, i + PAGE), limit: PAGE })) claims.set(c.id, c);
    return rows.map((h) => {
      const a = h.activityId ? acts.get(h.activityId) : null;
      const c = h.claimId ? claims.get(h.claimId) : null;
      return {
        ...svc.pubHours(h), kind: h.claimId ? 'claim' : 'activity', ref: a ? a.ref : null, name: a ? a.name : null, title: c ? c.title : null, organiser: c ? c.organiser : null, categoryName: categoryName(h.category),
      };
    });
  }

  const shapeTotals = (t) => ({
    minutes: t.minutes,
    time: R.hoursText(t.minutes),
    byCategory: Object.entries(t.byCategory).map(([category, minutes]) => ({ category, name: categoryName(category), minutes, time: R.hoursText(minutes) })).sort((a, b) => a.category.localeCompare(b.category)),
    byTerm: Object.entries(t.byTerm).map(([termId, minutes]) => ({ termId, minutes, time: R.hoursText(minutes) })).sort((a, b) => b.termId.localeCompare(a.termId)),
  });

  async function view(userId, query, { all }) {
    const { limit, offset } = svc.pageOf(query);
    const termId = svc.termOf(query);
    const category = svc.get(query, 'category');
    const filter = { userId, ...(all ? {} : { status: 'counted' }), ...(termId ? { termId } : {}), ...(category && R.CATEGORY_KEY.test(category) ? { category } : {}) };
    const [rows, total, totals] = await Promise.all([db.listActivityHours({ ...filter, limit, offset }), db.countActivityHours(filter), db.hoursTotals({ userId })]);
    return { items: await itemsOf(rows), total, totals: shapeTotals(totals) };
  }

  svc.myHours = async (user, query) => {
    if (!svc.rights.active(user)) return { items: [], total: 0, totals: shapeTotals({ minutes: 0, byCategory: {}, byTerm: {} }) };
    return view(user.id, query, { all: false });
  };

  svc.officeHours = async (user, userId, query) => {
    const student = typeof userId === 'string' && /^[A-Za-z0-9_:-]{1,80}$/.test(userId) ? await db.findUserById(userId) : null;
    if (!student || !svc.rights.managesUnit(user, student.orgUnitId || '')) throw svc.fail(svc.rights.managesAny(user) ? 404 : 403, svc.rights.managesAny(user) ? 'not_found' : 'forbidden');
    return { ...(await view(student.id, query, { all: true })), student: svc.person(student) };
  };

  async function countedRows(userId) {
    const rows = [];
    for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
      const part = await db.listActivityHours({ userId, status: 'counted', limit: PAGE, offset });
      rows.push(...part);
      if (part.length < PAGE) break;
    }
    return rows;
  }
  svc.countedRows = countedRows;

  svc.docRows = async (subject, lang) => {
    const rows = await countedRows(subject.id);
    const items = await itemsOf(rows);
    return {
      rows: items.map((i) => [formatDate(`${i.on}T00:00:00Z`, { lang: lang || undefined, timeZone: 'UTC' }), i.kind === 'claim' ? [i.title, i.organiser].filter(Boolean).join(' · ') : (lang === 'th' ? i.name.th || i.name.en : i.name.en), svc.categoryLabel(i.category, lang), i.time]),
      totals: shapeTotals(await db.hoursTotals({ userId: subject.id })),
      lastAt: rows.reduce((m, h) => (h.at > m ? h.at : m), ''),
    };
  };

  svc.transcriptPdf = async (user, lang, origin) => {
    const engine = svc.docgenEngine();
    if (!svc.featureOn('docgen') || !engine || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const rows = await countedRows(user.id);
    if (!rows.length) throw svc.fail(409, 'no_hours');
    const digest = crypto.createHash('sha256').update(JSON.stringify([user.id, lang || '', rows.map((h) => [h.id, h.minutes, h.on, h.category, h.version]).sort()])).digest('hex');
    const subject = await db.findUserById(user.id);
    if (!subject) throw svc.fail(404, 'not_found');
    let issued = null;
    for (let n = 0; n < 20; n += 1) {
      const id = `doc_act${digest.slice(0, 24)}${n ? `_${n}` : ''}`;
      const kept = await db.getIssuedDocument(id);
      if (kept && kept.revokedAt) continue;
      if (kept) {
        issued = { document: kept, pdf: null };
        break;
      }
      const made = await engine.issue({ id, templateKey: TEMPLATE, subjectUserId: subject.id, lang, fields: {}, issuedBy: subject, source: 'activities', origin });
      if (!made.document.revokedAt) {
        issued = made;
        break;
      }
    }
    if (!issued) throw svc.fail(503, 'try_again');
    const pdf = issued.pdf || (await engine.pdfOf(issued.document));
    return { pdf, name: `activity-transcript-${subject.studentId || 'student'}.pdf` };
  };
};

module.exports.TEMPLATE = TEMPLATE;
