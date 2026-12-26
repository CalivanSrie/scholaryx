'use strict';

const R = require('./rules');
const { holdOwnFiles } = require('../keyed-lock');

module.exports = function reporter(svc) {
  const own = async (user, id) => {
    const issue = await svc.issueOf(id);
    if (!issue || issue.reporterId !== user.id || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
    return issue;
  };
  const answer = async (saved, user) => ({ issue: svc.pub(saved, await svc.names([saved.reporterId, saved.assigneeId])) });
  const eventOf = (what, user, extra = {}) => ({ what, from: null, to: null, text: '', photoIds: [], internal: false, by: user.id, at: svc.nowIso(), ...extra });

  svc.comment = async (user, id, body) => {
    const issue = await svc.issueOf(id);
    const role = issue ? svc.role(user, issue) : null;
    if (!role) throw svc.fail(404, 'not_found');
    const given = svc.plain(body, ['text', 'photoIds', 'internal']);
    const fields = {};
    const text = svc.longText(typeof given.text === 'string' ? given.text : '', R.LIMITS.comment + 1);
    if (!text || Array.from(text).length > R.LIMITS.comment) fields.text = 'invalid';
    const internal = given.internal === undefined ? false : given.internal;
    if (typeof internal !== 'boolean' || (internal && role !== 'staff')) fields.internal = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const photoIds = await svc.ownPhotos(user, given.photoIds, R.LIMITS.eventPhotos);
    if (!R.isOpen(issue.status) && issue.status !== 'resolved') throw svc.fail(409, 'closed');
    const event = eventOf('comment', user, { text, photoIds, internal });
    let now = role;
    const saved = await svc.touch(issue.id, (cur) => {
      now = svc.role(user, cur);
      if (!now) throw svc.fail(404, 'not_found');
      if (internal && now !== 'staff') throw svc.invalid({ internal: 'invalid' });
      if (!R.isOpen(cur.status) && cur.status !== 'resolved') throw svc.fail(409, 'closed');
      return { next: cur, events: [event], quiet: internal };
    });
    const names = await svc.names([user.id]);
    return { event: await svc.eventView({ ...event, id: 'new', issueId: saved.id }, { names, staff: now === 'staff', viewerId: user.id, assigneeId: saved.assigneeId, tree: svc.access.tree() }) };
  };

  svc.confirm = async (user, id, body) => {
    const issue = await own(user, id);
    const version = svc.versionOf(svc.plain(body, ['version']));
    if (issue.status !== 'resolved') throw svc.fail(409, 'issue_changed');
    const at = svc.nowIso();
    const saved = await svc.save({ ...issue, status: 'closed', closedAt: at }, version, [eventOf('status', user, { from: 'resolved', to: 'closed', at })]);
    return answer(saved, user);
  };

  svc.reopen = async (user, id, body) => {
    const issue = await own(user, id);
    const given = svc.plain(body, ['version', 'text']);
    const version = svc.versionOf(given);
    const text = svc.longText(typeof given.text === 'string' ? given.text : '', R.LIMITS.comment + 1);
    if (!text || Array.from(text).length > R.LIMITS.comment) throw svc.invalid({ text: 'invalid' });
    if (issue.status !== 'resolved' && issue.status !== 'closed') throw svc.fail(409, 'issue_changed');
    if (!svc.reopenOpen(issue)) throw svc.fail(409, 'reopen_closed');
    const at = svc.nowIso();
    const saved = await svc.save({ ...issue, status: 'in_progress', resolvedAt: null, closedAt: null, reopened: issue.reopened + 1 }, version,
      [eventOf('reopened', user, { from: issue.status, to: 'in_progress', text, at })]);
    return answer(saved, user);
  };

  svc.rate = async (user, id, body) => {
    const issue = await own(user, id);
    const given = svc.plain(body, ['version', 'rating', 'note']);
    const version = svc.versionOf(given);
    const fields = {};
    if (!Number.isInteger(given.rating) || given.rating < 1 || given.rating > 5) fields.rating = 'invalid';
    const rawNote = given.note === undefined ? '' : given.note;
    const note = typeof rawNote === 'string' ? svc.longText(rawNote, R.LIMITS.ratingNote + 1) : null;
    if (note === null || Array.from(note).length > R.LIMITS.ratingNote) fields.note = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (issue.status !== 'resolved' && issue.status !== 'closed') throw svc.fail(409, 'issue_changed');
    if (issue.rating) throw svc.fail(409, 'already_rated');
    if (!svc.rateOpen(issue)) throw svc.fail(409, 'rate_closed');
    const at = svc.nowIso();
    const saved = await svc.save({ ...issue, rating: given.rating, ratingNote: note, ratedAt: at }, version, [eventOf('rated', user, { to: String(given.rating), at })]);
    return answer(saved, user);
  };

  holdOwnFiles(svc, ['comment']);
};
