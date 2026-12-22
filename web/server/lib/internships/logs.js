'use strict';

const R = require('./rules');

const WEEK = /^\d{1,2}$/;

module.exports = function logs(svc) {
  const { db } = svc;

  svc.pubLog = (l) => (l ? {
    week: l.week, from: l.from, text: l.text, hours: l.hours, status: l.status, submittedAt: l.submittedAt, reviewedAt: l.reviewedAt, comment: l.comment, version: l.version,
  } : null);

  const logsOn = () => {
    if (!svc.config().logs) throw svc.fail(404, 'not_found');
  };
  const weekOf = (i, raw) => {
    const n = typeof raw === 'string' && WEEK.test(raw) ? Number(raw) : NaN;
    const w = R.weeksOf(i.fromDate, i.toDate).find((x) => x.week === n);
    if (!w) throw svc.fail(404, 'not_found');
    return w;
  };
  const editUntil = (l) => (l && l.submittedAt ? new Date(Date.parse(l.submittedAt) + svc.config().logEditDays * R.DAY).toISOString() : null);

  svc.logsOf = async (user, id) => {
    logsOn();
    const i = await svc.internOf(id);
    if (!i || !(svc.rights.own(user, i) || svc.rights.supervises(user, i) || svc.rights.manages(user, i))) throw svc.fail(404, 'not_found');
    const list = ['approved', 'done', 'cancelled'].includes(i.status) ? await db.listInternLogs({ internshipId: i.id, limit: 60 }) : [];
    return {
      items: list.map((l) => ({ ...svc.pubLog(l), editUntil: l.status === 'submitted' ? editUntil(l) : null })), weeks: R.weeksOf(i.fromDate, i.toDate), today: svc.today(),
      logHoursMax: svc.config().logHoursMax, logEditDays: svc.config().logEditDays, status: i.status,
    };
  };

  const writable = async (user, id, rawWeek) => {
    logsOn();
    const i = await svc.ownOr404(user, id);
    const w = weekOf(i, rawWeek);
    if (i.status !== 'approved') throw svc.fail(409, 'log_closed');
    if (w.from > svc.today()) throw svc.fail(409, 'future_week');
    const cur = await db.getInternLog(i.id, w.week);
    if (cur && cur.status === 'reviewed') throw svc.fail(409, 'log_closed');
    if (cur && cur.status === 'submitted' && svc.clock() > Date.parse(editUntil(cur))) throw svc.fail(409, 'log_closed');
    return { i, w, cur };
  };
  const saveLog = async (row, expectedVersion) => {
    try {
      return await db.saveInternLog(row, { expectedVersion });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'log_changed');
      throw err;
    }
  };

  svc.putLog = async (user, id, rawWeek, body) => {
    const { i, w, cur } = await writable(user, id, rawWeek);
    const given = svc.bodyOf(body);
    if (svc.versionOf(given) !== (cur ? cur.version : 0)) throw svc.fail(409, 'log_changed');
    const fields = {};
    const text = svc.longText(given.text, 3000);
    const hours = given.hours === undefined || given.hours === null ? 0 : given.hours;
    if (!Number.isInteger(hours) || hours < 0 || hours > svc.config().logHoursMax) fields.hours = 'invalid';
    if (cur && cur.status === 'submitted' && !text) fields.text = 'required';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const saved = await saveLog({ ...(cur || {}), internshipId: i.id, week: w.week, from: w.from, text, hours, status: cur ? cur.status : 'draft' }, cur ? cur.version : 0);
    return { log: svc.pubLog(saved) };
  };

  svc.submitLog = async (user, id, rawWeek, body) => {
    const { i, w, cur } = await writable(user, id, rawWeek);
    if (!cur || cur.status !== 'draft' || svc.versionOf(svc.bodyOf(body)) !== cur.version) throw svc.fail(409, 'log_changed');
    if (!cur.text) throw svc.invalid({ text: 'required' });
    const saved = await saveLog({ ...cur, internshipId: i.id, week: w.week, status: 'submitted', submittedAt: svc.nowIso() }, cur.version);
    return { log: svc.pubLog(saved) };
  };

  svc.reviewLog = async (user, id, rawWeek, body) => {
    logsOn();
    const i = await svc.internOf(id);
    if (!i || !svc.rights.supervises(user, i)) throw svc.fail(404, 'not_found');
    const w = weekOf(i, rawWeek);
    const cur = await db.getInternLog(i.id, w.week);
    const given = svc.bodyOf(body);
    if (!cur || cur.status !== 'submitted' || svc.versionOf(given) !== cur.version || !['approved', 'done'].includes(i.status)) throw svc.fail(409, 'log_changed');
    const saved = await saveLog({ ...cur, status: 'reviewed', reviewedBy: user.id, reviewedAt: svc.nowIso(), comment: svc.longText(given.comment, 1000) }, cur.version);
    return { log: svc.pubLog(saved) };
  };
};
