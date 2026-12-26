'use strict';

const crypto = require('node:crypto');
const R = require('./ranking');
const { FILE_ID } = require('../../db/admissions/rows');

const STAFF_STATUSES = ['sent', 'withdrawn', 'reviewing', 'passed', 'waitlist', 'failed', 'confirmed', 'declined', 'enrolled'];
const NOTE_MAX = 2000;
const PAGE = 5000;
const DOC_KEY = /^[A-Za-z0-9_-]{1,40}$/;

module.exports = function staff(svc) {
  const { db } = svc;
  const adb = () => svc.adb();

  const statusOf = (query) => {
    const s = svc.get(query, 'status');
    if (!s) return STAFF_STATUSES;
    if (!STAFF_STATUSES.includes(s)) throw svc.invalid({ status: 'invalid' });
    return [s];
  };
  const programmeOf = (query, programmes) => {
    const p = svc.get(query, 'programmeId');
    if (!p) return '';
    if (!programmes.some((x) => x.id === p)) throw svc.invalid({ programmeId: 'invalid' });
    return p;
  };
  const roundView = (round, live) => ({
    id: round.id, code: round.code, name: round.name, kind: round.kind, status: round.status, unitId: round.unitId, announceAt: round.announceAt, confirmBy: round.confirmBy,
    passScore: round.passScore, scoreItems: round.scoreItems, committee: live.length,
  });
  const scoreView = (s, { note = false } = {}) => {
    const out = { reviewerId: s.reviewerId, items: s.items, total: s.total, at: s.at };
    if (note) {
      let text = '';
      try {
        text = s.noteSealed ? svc.adm.open(s.noteSealed) : '';
      } catch {
        text = '';
      }
      out.note = text;
    }
    return out;
  };
  const logView = async (user, round, applicants, ref) => {
    if (!applicants.length) return;
    const { log } = require('../access-log');
    await log(svc.ctx, { viewer: user, what: 'admissions.application', ref, subjects: applicants.map((id) => ({ id, unitId: svc.unitOf(round) })) });
  };

  svc.applications = async (user, roundId, query) => {
    const round = await svc.roundFor(user, roundId, (u, r) => svc.views(u, r) || svc.member(u, r) || svc.manages(u, r));
    const programmes = await adb().listProgrammes(round.id);
    const filter = { roundId: round.id, status: statusOf(query), numbered: true };
    const programmeId = programmeOf(query, programmes);
    if (programmeId) filter.programmeId = programmeId;
    const { limit, offset } = svc.pageOf(query);
    const [list, total, live] = await Promise.all([adb().listApplications({ ...filter, limit, offset }), adb().countApplications(filter), svc.liveCommittee(round)]);
    const ids = list.map((a) => a.id);
    const scores = ids.length && live.length ? await adb().listScores({ applicationIds: ids, reviewerId: live, limit: ids.length * live.length }) : [];
    const byApp = new Map();
    for (const s of scores) byApp.set(s.applicationId, [...(byApp.get(s.applicationId) || []), s]);
    const named = svc.views(user, round) || svc.member(user, round);
    const people = new Map();
    if (named) for (const id of new Set(list.map((a) => a.applicantId))) people.set(id, svc.nameOf(svc.details(await adb().getApplicant(id))));
    const items = list.map((a) => {
      const mine = (byApp.get(a.id) || []);
      const own = mine.find((s) => s.reviewerId === user.id) || null;
      const allIn = live.length > 0 && mine.length === live.length;
      return {
        id: a.id, number: a.number, status: a.status, sentAt: a.sentAt, programmeIds: a.programmeIds, ...(named ? { name: people.get(a.applicantId) || null } : {}),
        reviews: { done: mine.length, needed: live.length }, myScore: own ? { total: own.total, at: own.at } : null,
        ...(allIn ? { meanScore: R.round4(mine.reduce((n, s) => n + s.total, 0) / mine.length) } : {}),
      };
    });
    if (named) await logView(user, round, [...people.keys()], round.id);
    const courseNames = new Map();
    for (const id of new Set(programmes.map((p) => p.curriculumId).filter(Boolean))) courseNames.set(id, ((await svc.db.getCurriculum(id)) || {}).name || null);
    return {
      round: roundView(round, live), programmes: programmes.map((p) => ({ id: p.id, curriculumId: p.curriculumId, majorId: p.majorId, level: p.level, seats: p.seats, waitlist: p.waitlist, name: courseNames.get(p.curriculumId) || null })),
      items, total, limit, offset, can: { score: svc.member(user, round), rank: svc.manages(user, round) },
    };
  };

  svc.application = async (user, id) => {
    const { app, round } = await svc.appFor(user, id, (u, r) => svc.views(u, r) || svc.member(u, r));
    const [applicant, files, live, result] = await Promise.all([adb().getApplicant(app.applicantId), adb().listApplicationFiles(app.id), svc.liveCommittee(round), adb().getResult(app.id)]);
    const scores = live.length ? await adb().listScores({ applicationId: app.id, reviewerId: [...live, svc.IMPORT], limit: live.length + 1 }) : [];
    const mine = scores.find((s) => s.reviewerId === user.id) || null;
    const members = scores.filter((s) => s.reviewerId !== svc.IMPORT);
    const allIn = live.length > 0 && members.length === live.length;
    const names = allIn ? await svc.namesOf(members.map((s) => s.reviewerId)) : new Map();
    const details = svc.details(applicant);
    const wanted = new Map((await adb().listRoundDocuments(round.id)).map((d) => [d.key, d.name]));
    const out = {
      application: {
        id: app.id, number: app.number, status: app.status, sentAt: app.sentAt, programmeIds: app.programmeIds, round: { id: round.id, code: round.code, scoreItems: round.scoreItems },
        applicant: { id: app.applicantId, details },
      },
      files: files.map((f) => ({ id: f.id, docKey: f.docKey, name: wanted.get(f.docKey) || null, size: f.size, at: f.at })),
      reviews: {
        done: members.length, needed: live.length, allIn, mine: mine ? scoreView(mine, { note: true }) : null,
        others: allIn ? members.filter((s) => s.reviewerId !== user.id).map((s) => ({ ...scoreView(s, { note: true }), name: (names.get(s.reviewerId) || {}).name || '' })) : [],
        imported: scores.find((s) => s.reviewerId === svc.IMPORT) ? scoreView(scores.find((s) => s.reviewerId === svc.IMPORT)) : null,
      },
      result: result ? { outcome: result.outcome, programmeId: result.programmeId, rank: result.rank, published: Boolean(result.publishedAt) } : null,
      can: { score: svc.member(user, round) && svc.RANKED.includes(app.status) },
    };
    await logView(user, round, [app.applicantId], app.id);
    return out;
  };

  svc.file = async (user, id, fileId) => {
    if (typeof fileId !== 'string' || !FILE_ID.test(fileId)) throw svc.fail(404, 'not_found');
    const { app, round } = await svc.appFor(user, id, (u, r) => svc.views(u, r) || svc.member(u, r));
    const row = (await adb().listApplicationFiles(app.id)).find((f) => f.id === fileId);
    if (!row) throw svc.fail(404, 'not_found');
    let buffer;
    try {
      buffer = await svc.adm.readFile(app.applicantId, row.id);
    } catch {
      throw svc.fail(404, 'not_found');
    }
    const pdf = buffer.subarray(0, 5).toString('latin1') === '%PDF-';
    await logView(user, round, [app.applicantId], app.id);
    const key = DOC_KEY.test(row.docKey) ? row.docKey : 'document';
    return { buffer, mime: pdf ? 'application/pdf' : 'image/webp', name: `${app.number || 'application'}-${key}.${pdf ? 'pdf' : 'webp'}` };
  };

  svc.itemsOf = (round, given, fields) => {
    const list = Array.isArray(round.scoreItems) ? round.scoreItems.filter((x) => x && x.key) : [];
    const src = given && typeof given === 'object' && !Array.isArray(given) ? given : null;
    if (!src) {
      fields.items = 'invalid';
      return null;
    }
    const items = {};
    let total = 0;
    for (const k of Object.keys(src)) if (!list.some((x) => x.key === k)) fields[`items.${k}`] = 'unknown_field';
    for (const it of list) {
      const v = src[it.key];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > Number(it.max) || Math.abs(Math.round(v * 100) - v * 100) > 1e-7) {
        fields[`items.${it.key}`] = v === undefined ? 'required' : 'invalid';
        continue;
      }
      items[it.key] = v;
      total += v * (Number.isFinite(Number(it.weight)) ? Number(it.weight) : 1);
    }
    return { items, total: R.round4(total) };
  };

  svc.frozen = async (round) => {
    const r = await adb().getRanking(round.id);
    return Boolean(r) && ['pending', 'approved', 'published'].includes(r.status);
  };

  svc.score = async (user, id, body) => {
    const given = svc.bodyOf(body, ['items', 'note']);
    const { app, round } = await svc.appFor(user, id, (u, r) => svc.member(u, r));
    if (!svc.RANKED.includes(app.status)) throw svc.fail(409, 'application_closed');
    if (!SCORING_OPEN(round)) throw svc.fail(409, 'review_closed');
    if (!(round.scoreItems || []).length) throw svc.fail(409, 'no_score_items');
    const fields = {};
    const parsed = svc.itemsOf(round, given.items, fields);
    let note = '';
    if (given.note !== undefined && given.note !== null) {
      if (typeof given.note !== 'string' || Array.from(given.note).length > NOTE_MAX) fields.note = 'invalid';
      else note = svc.longText(given.note.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ''), NOTE_MAX);
    }
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return svc.serial(`round|${round.id}`, async () => {
      if (await svc.frozen(round)) throw svc.fail(409, 'ranking_pending');
      const at = svc.now();
      const saved = await adb().saveScore({ applicationId: app.id, reviewerId: user.id, items: parsed.items, total: parsed.total, noteSealed: note ? svc.adm.seal(note) : '', at });
      svc.note('admissions.scored', { roundId: round.id, applicationId: app.id, by: user.id });
      await svc.markReviewed(app, round, user);
      return { score: scoreView(saved, { note: true }) };
    });
  };

  svc.importScore = async (user, round, applicationId, given) => {
    const app = await svc.appOf(applicationId);
    if (!app || app.roundId !== round.id || !svc.RANKED.includes(app.status)) throw svc.fail(409, 'application_closed');
    const fields = {};
    const parsed = svc.itemsOf(round, given, fields);
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return svc.serial(`round|${round.id}`, async () => {
      if (await svc.frozen(round)) throw svc.fail(409, 'ranking_pending');
      await adb().saveScore({ applicationId: app.id, reviewerId: svc.IMPORT, items: parsed.items, total: parsed.total, noteSealed: '', at: svc.now() });
      svc.note('admissions.score_imported', { roundId: round.id, applicationId: app.id, by: user.id });
    });
  };

  svc.importedRows = async (round) => {
    const out = [];
    const total = await adb().countApplications({ roundId: round.id, status: svc.RANKED });
    for (let offset = 0; offset < total; offset += 1000) {
      const apps = await adb().listApplications({ roundId: round.id, status: svc.RANKED, limit: 1000, offset });
      const scores = apps.length ? await adb().listScores({ applicationIds: apps.map((a) => a.id), reviewerId: svc.IMPORT, limit: apps.length }) : [];
      const by = new Map(scores.map((x) => [x.applicationId, x]));
      for (const a of apps) {
        const sc = by.get(a.id);
        if (!sc) continue;
        for (const [item, score] of Object.entries(sc.items)) out.push({ application_number: a.number, item, score: String(score) });
      }
    }
    return out;
  };

  svc.plan = async (round, { reviewers = null } = {}) => {
    let list = reviewers;
    if (!list) {
      const r = await svc.reviewersOf(round);
      if (!r.live.length) throw svc.fail(409, 'committee_empty');
      list = r.all;
    }
    const counts = await adb().scoreCounts({ roundId: round.id, reviewerIds: list, status: svc.RANKED });
    const missing = counts.applications * list.length - counts.scores;
    if (missing > 0) throw svc.fail(409, 'reviews_missing', { missing });
    const apps = [];
    for (let offset = 0; offset < counts.applications; offset += PAGE) {
      const page = await adb().scoreTotals({ roundId: round.id, reviewerIds: list, status: svc.RANKED, limit: PAGE, offset });
      for (const a of page) apps.push({ ...a, total: a.n ? a.sum / a.n : 0 });
      if (page.length < PAGE) break;
    }
    const programmes = await adb().listProgrammes(round.id);
    const out = R.rank({ apps, programmes, passScore: round.passScore });
    return { reviewers: list, rows: out.rows, counts: out.counts, digest: R.digestOf(out.rows), applications: apps };
  };

  svc.rankingView = (r) => (r ? { status: r.status, caseId: r.caseId, counts: r.counts, createdAt: r.createdAt, version: r.version } : null);

  const intakeOver = (round) => ['closed', 'reviewing'].includes(round.status)
    || (round.status === 'open' && Boolean(round.closesAt) && Date.parse(round.closesAt) <= svc.clock());

  const hasDecider = async (round, ranker) => {
    const access = svc.ctx.access;
    const unitId = svc.unitOf(round);
    const roleIds = access.roles().filter((r) => (r.permissions || []).includes('admissions.decide')).map((r) => r.id);
    const taken = new Set([ranker, round.createdBy, ...(round.committeeIds || [])]);
    for (const roleId of roleIds) {
      for (const u of await svc.db.listUsers({ roleId, roleScopeUnitIds: access.tree().ancestors(unitId), active: true, limit: 200 })) {
        if (taken.has(u.id) || !svc.decides(u, round)) continue;
        if (!(await adb().scoreCounts({ roundId: round.id, reviewerIds: [u.id] })).scores) return true;
      }
    }
    return false;
  };

  svc.rank = async (user, id, body) => {
    svc.bodyOf(body || {}, []);
    const round = await svc.roundFor(user, id, (u, r) => svc.manages(u, r));
    if (!intakeOver(round)) throw svc.fail(409, 'round_not_closed');
    return svc.serial(`round|${round.id}`, async () => {
      const cur = await adb().getRanking(round.id);
      if (cur && cur.status === 'pending') throw svc.fail(409, 'ranking_pending');
      if (cur && ['approved', 'published'].includes(cur.status)) throw svc.fail(409, 'results_out');
      const plan = await svc.plan(round);
      if (!(await hasDecider(round, user.id))) throw svc.fail(409, 'no_decider');
      const e = svc.requireEngine();
      const caseId = `wf_${crypto.randomBytes(12).toString('base64url')}`;
      let saved;
      try {
        saved = await adb().saveRanking({ roundId: round.id, caseId, status: 'pending', digest: plan.digest, counts: plan.counts, createdBy: user.id, createdAt: svc.now() },
          { expectedVersion: cur ? cur.version : 0 });
      } catch (err) {
        if (svc.conflict(err)) throw svc.fail(409, 'ranking_pending');
        throw err;
      }
      try {
        await e.start({
          id: caseId, type: svc.TYPES.results, subjectUserId: user.id, createdBy: user.id, unitId: svc.unitOf(round),
          title: { en: `Admission results ${round.code}`, th: `ผลการคัดเลือก ${round.code}` },
          payload: { roundId: round.id, code: round.code, digest: plan.digest, counts: plan.counts, reviewers: plan.reviewers, version: saved.version },
        });
      } catch (err) {
        await adb().saveRanking({ roundId: round.id, status: 'cancelled', caseId: null }, { expectedVersion: saved.version }).catch(() => {});
        throw err;
      }
      if (round.status !== 'reviewing') {
        await adb().saveRound({ id: round.id, status: 'reviewing' }, { expectedVersion: round.version }).catch((err) => {
          if (!svc.conflict(err)) throw err;
        });
      }
      svc.note('admissions.ranked', { roundId: round.id, by: user.id, detail: { caseId, ...plan.counts } });
      svc.audit({ action: 'admissions_ranked', name: `${round.code} ${caseId}` }, user);
      return { ranking: svc.rankingView(await adb().getRanking(round.id)) };
    });
  };

  svc.preview = async (user, id, query) => {
    const round = await svc.roundFor(user, id, (u, r) => svc.manages(u, r) || svc.decides(u, r) || svc.views(u, r));
    const { limit, offset } = svc.pageOf(query);
    const ranking = await adb().getRanking(round.id);
    const numbers = async (rows) => {
      const apps = rows.length ? await adb().listApplications({ ids: rows.map((r) => r.applicationId), limit: rows.length }) : [];
      const by = new Map(apps.map((a) => [a.id, a.number]));
      return rows.map((r) => ({ applicationId: r.applicationId, number: by.get(r.applicationId) || null, programmeId: r.programmeId, rank: r.rank, outcome: r.outcome, total: r.total }));
    };
    if (ranking && ['approved', 'published'].includes(ranking.status)) {
      const [rows, total] = await Promise.all([adb().listResults({ roundId: round.id, limit, offset }), adb().countResults({ roundId: round.id })]);
      return { ranking: svc.rankingView(ranking), rows: await numbers(rows), total, limit, offset, written: true };
    }
    let held = null;
    if (!intakeOver(round)) held = { blocked: 'round_not_closed', closesAt: round.closesAt };
    else if (!(await hasDecider(round, user.id))) held = { blocked: 'no_decider' };
    let plan;
    try {
      plan = await svc.plan(round);
    } catch (err) {
      if (err.code === 'reviews_missing' || err.code === 'committee_empty') return { ranking: svc.rankingView(ranking), rows: [], total: 0, limit, offset, missing: err.code, written: false, ...held };
      throw err;
    }
    const sorted = [...plan.rows].sort((a, b) => (a.programmeId || '￿').localeCompare(b.programmeId || '￿') || (a.outcome === b.outcome ? 0 : a.outcome === 'passed' ? -1 : b.outcome === 'passed' ? 1 : a.outcome === 'waitlist' ? -1 : 1)
      || (a.rank || 0) - (b.rank || 0) || (a.applicationId < b.applicationId ? -1 : 1));
    return { ranking: svc.rankingView(ranking), counts: plan.counts, rows: await numbers(sorted.slice(offset, offset + limit)), total: sorted.length, limit, offset, written: false, ...held };
  };
};

const SCORING_OPEN = (round) => ['open', 'closed', 'reviewing'].includes(round.status);
