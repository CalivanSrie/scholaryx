'use strict';

const assert = require('node:assert/strict');
const testFiles = require('../lib/test-files');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { issuesWorld } = require('./issues');

const sample = (tag, n, extra = {}) => ({
  id: `iss_${crypto.randomUUID()}`, ref: `IS-${tag.slice(0, 4).toUpperCase().replace(/[^0-9A-HJKMNP-TV-Z]/g, '0')}${String(n).padStart(4, '0')}`, reporterId: `${tag}_reporter`, category: 'it',
  unitId: `ou_${tag}`, campusId: null, building: '', room: '', place: 'Room', title: 'Lamp', description: '', photoIds: [], priority: 'normal', status: 'new', assigneeId: null,
  dueAt: new Date(Date.now() + 72 * 3600e3).toISOString(), resolvedAt: null, closedAt: null, reopened: 0, rating: null, ratingNote: '', ratedAt: null, ...extra,
});
const created = (by, at) => ({ what: 'created', from: null, to: 'new', text: '', photoIds: [], internal: false, by, at });

async function adapterChecks(check, db, label, tag) {
  await check(`issues review (${label}): appendIssueEvents adds events at the expected version without a new version or update time, and refuses another version`, async () => {
    const at = new Date(Date.now() - 3600e3).toISOString();
    const i = await db.addIssue(sample(tag, 1, { createdAt: at }), created(`${tag}_reporter`, at));
    const out = await db.appendIssueEvents(i.id, { expectedVersion: i.version, events: [{ what: 'comment', text: 'note', photoIds: [], internal: true, by: `${tag}_staff`, at: new Date().toISOString() }] });
    assert.equal(out.version, i.version);
    const stored = await db.getIssue(i.id);
    assert.equal(stored.version, i.version);
    assert.equal(stored.updatedAt, i.updatedAt);
    assert.equal((await db.listIssueEvents({ issueId: i.id })).length, 2);
    await assert.rejects(db.appendIssueEvents(i.id, { expectedVersion: i.version + 1, events: [{ what: 'comment', text: 'x', internal: true, by: 'x' }] }), (err) => err.name === 'ConflictError' || /version/.test(err.message));
    await assert.rejects(db.appendIssueEvents(`iss_${crypto.randomUUID()}`, { expectedVersion: 1, events: [] }), (err) => err.name === 'ConflictError' || /version/.test(err.message));
    assert.equal((await db.listIssueEvents({ issueId: i.id })).length, 2);
  });

  await check(`issues review (${label}): listIssueEvents finds the event naming a photo past any page, with the internal filter applied`, async () => {
    const at = new Date(Date.now() - 7200e3).toISOString();
    const i = await db.addIssue(sample(tag, 2, { createdAt: at }), created(`${tag}_reporter`, at));
    const ev = (n, extra = {}) => ({ what: 'comment', text: `e${n}`, photoIds: [], internal: false, by: `${tag}_staff`, at: new Date(Date.parse(at) + 1000 + n).toISOString(), ...extra });
    const pid = `ip_${crypto.randomBytes(16).toString('hex')}`;
    const hid = `ip_${crypto.randomBytes(16).toString('hex')}`;
    const events = [...Array.from({ length: 520 }, (_, n) => ev(n)), ev(600, { photoIds: [pid] }), ev(601, { photoIds: [hid], internal: true })];
    await db.appendIssueEvents(i.id, { expectedVersion: i.version, events });
    const [found] = await db.listIssueEvents({ issueId: i.id, photoId: pid, limit: 1 });
    assert.equal(found && found.text, 'e600');
    assert.equal((await db.listIssueEvents({ issueId: i.id, photoId: hid, internal: false, limit: 1 })).length, 0);
    assert.equal((await db.listIssueEvents({ issueId: i.id, photoId: hid, limit: 1 }))[0].text, 'e601');
    assert.equal((await db.listIssueEvents({ issueId: `iss_${crypto.randomUUID()}`, photoId: pid, limit: 1 })).length, 0);
    const page = await db.listIssueEvents({ issueId: i.id, limit: 201, offset: 400 });
    assert.equal(page.length, 123);
    assert.equal(page[page.length - 1].text, 'e601');
  });

  await check(`issues review (${label}): addIssue with a creation time stores the same update time, so updatedSince treats a back-dated report alike on every store`, async () => {
    const at = new Date(Date.now() - 10 * 864e5).toISOString();
    const i = await db.addIssue(sample(tag, 3, { createdAt: at }), created(`${tag}_reporter`, at));
    assert.equal(i.createdAt, at);
    assert.equal(i.updatedAt, at);
    assert.equal((await db.getIssue(i.id)).updatedAt, at);
    const since = new Date(Date.now() - 864e5).toISOString();
    assert.ok(!(await db.listIssues({ unitIds: [`ou_${tag}`], updatedSince: since, limit: 50 })).some((r) => r.id === i.id));
    const now = await db.addIssue(sample(tag, 4), created(`${tag}_reporter`, new Date().toISOString()));
    assert.equal(now.updatedAt, now.createdAt);
  });

  const made = [];
  await check(`issues review (${label}): listUsers with roleScopeUnitIds keeps holders of the role over one of those units or with no unit scope`, async () => {
    const units = (await db.listOrgUnits()).filter((u) => u.parentId && u.active !== false);
    assert.ok(units.length >= 2);
    const [a, b] = units;
    const plain = (await db.listRoles()).filter((r) => r.id !== 'admin' && !(r.permissions || []).some((k) => /^(issues|admin)\./.test(k)));
    const role = (plain.find((r) => r.id === 'teacher') || plain[0]).id;
    const person = async (key, scopeUnitId) => {
      const u = await db.createUser({
        studentId: `${tag}${key}`, email: `${tag}${key}@example.org`, name: `${tag} ${key}`, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: a.id, roles: [{ roleId: role, scopeUnitId }],
      });
      made.push(u.id);
      return u.id;
    };
    const ua = await person('a', a.id);
    const ub = await person('b', b.id);
    const un = await person('n', null);
    const got = async (scopes) => (await db.listUsers({ roleId: role, roleScopeUnitIds: scopes, q: tag, limit: 10 })).map((u) => u.id).sort();
    assert.deepEqual(await got([a.id]), [ua, un].sort());
    assert.deepEqual(await got([b.id]), [ub, un].sort());
    assert.deepEqual(await got([a.id, b.id]), [ua, ub, un].sort());
    assert.deepEqual(await got([]), [un]);
    assert.deepEqual((await db.listUsers({ roleId: role, q: tag, limit: 10 })).map((u) => u.id).sort(), [ua, ub, un].sort());
  });
  return made;
}

async function issueReviewChecks({ check, root }) {
  const w = await issuesWorld(root);
  const { x, db, ids, user, refused, units } = w;
  const draft = (extra = {}) => ({ category: 'it', place: 'Room 301', title: 'Projector', description: 'Broken', ...extra });
  const report = async (who = 'student', extra = {}) => (await x.create(await user(who), draft(extra))).issue;
  const photo = async (who) => (await x.upload(await user(who), testFiles.WEBP.lossy, 'p.webp')).file;
  const first = (names, before) => {
    const orig = Object.fromEntries(names.filter((n) => typeof db[n] === 'function').map((n) => [n, db[n]]));
    let done = false;
    for (const [n, fn] of Object.entries(orig)) {
      db[n] = async (...a) => {
        if (!done) {
          done = true;
          await before(...a);
        }
        return fn.apply(db, a);
      };
    }
    return () => Object.assign(db, orig);
  };
  try {
    await adapterChecks(check, db, 'json', `rv${crypto.randomBytes(3).toString('hex')}`);

    await check('issues review: a comment re-checks the writer against the report as stored when a move to another unit lands during the write', async () => {
      const i = await report('student');
      const h = await user('handler');
      const undo = first(['saveIssue', 'appendIssueEvents'], async (a) => {
        const cur = await db.getIssue(typeof a === 'string' ? a : a.id);
        await db.saveIssue({ ...cur, unitId: units.fac2.id, assigneeId: null, status: 'new' }, { expectedVersion: cur.version, events: [] });
      });
      try {
        await refused(x.comment(h, i.id, { text: 'internal after the move', internal: true }), 'not_found', 404);
      } finally {
        undo();
      }
      const events = await db.listIssueEvents({ issueId: i.id });
      assert.ok(!events.some((e) => e.what === 'comment'), 'no note lands on the moved report');
    });

    await check('issues review: an internal note leaves the version and the update time the reporter sees as they were; a public reply still moves them', async () => {
      const i = await report('student');
      const h = await user('handler');
      const s = await user('student');
      const before = (await x.view(s, i.id)).issue;
      await new Promise((r) => { setTimeout(r, 5); });
      await x.comment(h, i.id, { text: 'internal only', internal: true });
      const after = (await x.view(s, i.id)).issue;
      assert.equal(after.version, before.version);
      assert.equal(after.updatedAt, before.updatedAt);
      assert.equal((await x.view(h, i.id)).events.filter((e) => e.internal).length, 1);
      const staffView = (await x.view(h, i.id)).issue;
      const resolved = (await x.setStatus(h, i.id, { version: staffView.version, status: 'resolved', text: 'fixed' })).issue;
      const seen = (await x.view(s, i.id)).issue;
      assert.equal(seen.version, resolved.version);
      await x.comment(h, i.id, { text: 'internal after resolve', internal: true });
      assert.equal((await x.confirm(s, i.id, { version: seen.version })).issue.status, 'closed');
      const j = await report('student');
      await x.comment(h, j.id, { text: 'public reply' });
      assert.equal((await x.view(s, j.id)).issue.version, j.version + 1);
    });

    await check('issues review: a photo is found wherever its event is, still only for the reporter (public) or a handler of the unit, and the timeline pages through every event', async () => {
      const i = await report('student');
      const h = await user('handler');
      const s = await user('student');
      const filler = Array.from({ length: 650 }, (_, n) => ({ what: 'comment', text: `n${n}`, photoIds: [], internal: n % 2 === 0, by: ids.handler, at: new Date(Date.now() - 1000 + n).toISOString() }));
      const cur = await db.getIssue(i.id);
      await db.appendIssueEvents(i.id, { expectedVersion: cur.version, events: filler });
      const pub = await photo('handler');
      const hidden = await photo('handler');
      await x.comment(h, i.id, { text: 'public with photo', photoIds: [pub.id] });
      await x.comment(h, i.id, { text: 'internal with photo', photoIds: [hidden.id], internal: true });
      assert.equal((await x.download(h, i.id, pub.id)).mime, 'image/webp');
      assert.equal((await x.download(h, i.id, hidden.id)).mime, 'image/webp');
      assert.equal((await x.download(s, i.id, pub.id)).mime, 'image/webp');
      await refused(x.download(s, i.id, hidden.id), 'not_found', 404);
      for (const who of ['student2', 'handlerFar', 'admin']) await refused(x.download(await user(who), i.id, pub.id), 'not_found', 404);
      const all = async (who) => {
        const out = [];
        let offset = 0;
        for (let n = 0; n < 20 && offset !== null; n += 1) {
          const page = await x.view(await user(who), i.id, { get: (k) => (k === 'offset' ? String(offset) : '') });
          out.push(...page.events);
          offset = page.eventsNext;
        }
        return out;
      };
      const staffAll = await all('handler');
      assert.equal(staffAll.length, 653);
      assert.equal(new Set(staffAll.map((e) => e.id)).size, 653);
      assert.equal(staffAll[staffAll.length - 1].text, 'internal with photo');
      const reporterAll = await all('student');
      assert.equal(reporterAll.length, 1 + 325 + 1);
      assert.ok(reporterAll.every((e) => !e.internal));
      assert.equal((await x.view(h, i.id)).events.length <= 200, true);
      await refused(x.view(h, i.id, { get: (k) => (k === 'offset' ? '-1' : '') }), 'invalid_fields', 400);
      await refused(x.view(h, i.id, { get: (k) => (k === 'offset' ? 'x' : '') }), 'invalid_fields', 400);
      const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'issues-detail.js'), 'utf8');
      assert.ok(page.includes('eventsNext') && page.includes("t('issues.moreEvents')"), 'the detail page offers the later events');
    });

    await check('issues review: control characters are removed from every text a person writes (line breaks kept in long text), so nothing reaches the database that postgres refuses', async () => {
      const bad = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
      const i = await report('student', { title: 'Broken\u0000lamp\u0007', place: 'Room\u0001 9', building: 'A\u001bB', room: '1\u00852', description: 'one\u0000two\r\nthree\u000bfour\tfive' });
      const stored = await db.getIssue(i.id);
      for (const k of ['title', 'place', 'building', 'room', 'description']) assert.ok(!bad.test(stored[k]), `${k}: ${JSON.stringify(stored[k])}`);
      assert.equal(stored.title, 'Broken lamp');
      assert.ok(stored.description.includes('\n'));
      const h = await user('handler');
      await x.comment(h, i.id, { text: 'note\u0000 here', internal: true });
      await x.comment(await user('student'), i.id, { text: 'reply\u0000\u0008 there' });
      const cur = await db.getIssue(i.id);
      await x.setStatus(h, i.id, { version: cur.version, status: 'waiting', text: 'wait\u0000ing' });
      const events = await db.listIssueEvents({ issueId: i.id });
      assert.ok(events.every((e) => !bad.test(e.text)), JSON.stringify(events.map((e) => e.text)));
      const listed = await x.office(h, { get: (k) => (k === 'q' ? 'Broken\u0000lamp' : '') });
      assert.ok(listed.items.some((r) => r.id === i.id));
      const rated = await report('student');
      const r0 = await db.getIssue(rated.id);
      const resolved = (await x.setStatus(h, rated.id, { version: r0.version, status: 'resolved', text: 'done' })).issue;
      await x.rate(await user('student'), rated.id, { version: resolved.version, rating: 4, note: 'good\u0000 job' });
      assert.ok(!bad.test((await db.getIssue(rated.id)).ratingNote));
    });

    await check('issues review: the handlers list looks only at role holders whose scope covers the unit, so many handlers elsewhere never crowd out the unit\'s own; the page lets a handler take a report and search by name', async () => {
      const started = Date.now();
      for (let n = 0; n < 510; n += 1) {
        await db.createUser({
          studentId: `rvfar${n}`, email: `rvfar${n}@example.org`, name: `Aa Far ${String(n).padStart(3, '0')}`, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: units.dept2.id,
          roles: [{ roleId: 'helpdesk', scopeUnitId: units.dept2.id }],
        });
      }
      await w.access.reload(db);
      assert.ok(Date.now() - started < 60e3);
      const h = await user('handler');
      const list = (await x.handlers(h, { get: (k) => (k === 'unitId' ? units.fac.id : '') })).items.map((r) => r.id).sort();
      assert.deepEqual(list, [ids.handler, ids.handler2, ids.manager, ids.rootHandler].sort());
      const far = (await x.handlers(await user('handlerFar'), { get: (k) => (k === 'unitId' ? units.dept2.id : '') })).items;
      assert.equal(far.length, 20);
      const json = (await db.listUsers({ roleId: 'helpdesk', roleScopeUnitIds: [units.fac.id], limit: 50 })).map((u) => u.id).sort();
      assert.deepEqual(json, [ids.handler, ids.handler2].sort());
      assert.equal((await db.listUsers({ roleId: 'helpdesk', roleScopeUnitIds: [units.top.id], limit: 50 })).map((u) => u.id).join(), ids.rootHandler);
      const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'issues-detail.js'), 'utf8');
      assert.ok(page.includes('data.viewer.handler ? btn(t(\'issues.takeIt\')'), 'take it myself follows the viewer right, not the list');
      assert.ok(page.includes('&q=${enc('), 'the handler picker searches by name');
    });

    await check('issues review: settings refuse a closed unit for a category, and a saved category whose unit was closed falls back to the root', async () => {
      const cfg = JSON.parse(JSON.stringify(x.config()));
      assert.equal(cfg.categories.find((c) => c.key === 'utilities').unitId, units.fac2.id);
      await db.updateOrgUnit(units.dept2.id, { active: false });
      await w.access.reload(db);
      try {
        const next = JSON.parse(JSON.stringify(cfg));
        next.categories[0].unitId = units.dept2.id;
        const e = await refused(Promise.resolve().then(() => x.readSettings(next)), 'invalid_fields', 400);
        assert.equal(e.fields['categories.0.unitId'], 'invalid');
        const saved = w.settings.getOverrides();
        w.settings.saveOverrides({ ...saved, issues: { ...saved.issues, categories: saved.issues.categories.map((c) => (c.key === 'other' ? { ...c, unitId: units.dept2.id } : c)) } });
        assert.equal(x.categoryOf('other').unitId, units.top.id);
        assert.equal(x.categoryOf('utilities').unitId, units.fac2.id);
        const made = (await x.create(await user('student'), draft({ category: 'other' }))).issue;
        assert.equal((await db.getIssue(made.id)).unitId, units.top.id);
        w.settings.saveOverrides(saved);
      } finally {
        await db.updateOrgUnit(units.dept2.id, { active: true });
        await w.access.reload(db);
      }
    });

    await check('issues review: the office unit pickers offer only units in the viewer\'s scope — the queue by handle or manage, the report by manage — while reassign keeps every unit', async () => {
      const m = await x.options(await user('manager'));
      assert.deepEqual([...m.scope].sort(), [units.fac.id, units.dept.id].sort());
      assert.deepEqual([...m.manageScope].sort(), [units.fac.id, units.dept.id].sort());
      assert.ok(m.units.some((u) => u.id === units.fac2.id), 'reassign may still pick any unit');
      const hd = await x.options(await user('handler'));
      assert.deepEqual(hd.manageScope, []);
      assert.equal((await x.options(await user('rootManager'))).manageScope, null);
      assert.equal((await x.options(await user('student'))).manageScope, undefined);
      const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'issues-office.js'), 'utf8');
      assert.ok(page.includes('inScope(options.scope)') && page.includes('inScope(options.manageScope)'), 'the queue and report pickers filter by scope');
    });

    await check('issues review: after moving a report away the page shows the move instead of a 404, and the list tabs read the report id from the address each time', async () => {
      const m = await user('manager');
      const i = await report('student');
      await x.reassign(m, i.id, { version: i.version, unitId: units.fac2.id, text: 'other faculty' });
      await refused(x.view(m, i.id), 'not_found', 404);
      const read = (f) => fs.readFileSync(path.join(root, 'public', 'js', 'pages', f), 'utf8');
      const detail = read('issues-detail.js');
      assert.ok(detail.includes("t('issues.movedAway')") && detail.includes('err.status === 404'), 'a move away ends on a message, not an error');
      const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      for (const k of ['issues.movedAway', 'issues.moreEvents', 'issues.handlerSearch', 'issues.handlerFind']) assert.ok(en[k] && th[k], k);
      assert.deepEqual(Object.keys(en).filter((k) => k.startsWith('issues.')).sort(), Object.keys(th).filter((k) => k.startsWith('issues.')).sort());
      for (const f of ['issues.js', 'issues-office.js']) {
        const src = read(f);
        assert.ok(!/const id = params\.get\('id'\)/.test(src) || /new URLSearchParams\(location\.search\)\.get\('id'\)/.test(src.slice(src.indexOf('setUpTabs('))), `${f} reads the id when the tab opens`);
      }
    });

    await check('issues review: the report form learns per category whether the writer may pick any priority, matching what the server accepts', async () => {
      const flags = async (who) => Object.fromEntries((await x.options(await user(who))).categories.map((c) => [c.key, c.anyPriority]));
      const hd = await flags('handler');
      assert.equal(hd.it, true);
      assert.equal(hd.utilities, false);
      assert.equal(hd.other, false);
      assert.ok(Object.values(await flags('rootHandler')).every((v) => v === true));
      assert.ok(Object.values(await flags('student')).every((v) => v === false));
      await refused(x.create(await user('handler'), draft({ category: 'utilities', priority: 'low' })), 'invalid_fields', 400);
      assert.equal((await x.create(await user('handler'), draft({ category: 'it', priority: 'low' }))).issue.priority, 'low');
      const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'issues.js'), 'utf8');
      assert.ok(page.includes('anyPriority'), 'the form switches the priority control with the category');
    });

    await check('issues review: after the close job closes a resolved report the reporter is still offered reopening inside the window, and rating only inside its window', async () => {
      const DAY = 864e5;
      const i = await report('student');
      const h = await user('handler');
      const s = await user('student');
      const cur = await db.getIssue(i.id);
      await x.setStatus(h, i.id, { version: cur.version, status: 'resolved', text: 'fixed' });
      try {
        const early = (await x.view(s, i.id)).viewer;
        assert.equal(early.canReopen, true);
        assert.equal(early.canRate, true);
        assert.equal((await x.view(h, i.id)).viewer.canReopen, false);
        w.clock.add(8 * DAY);
        await w.jobs.get('issues.close').fn();
        const closed = await x.view(s, i.id);
        assert.equal(closed.issue.status, 'closed');
        assert.equal(closed.viewer.canReopen, true);
        w.clock.add(7 * DAY);
        assert.equal((await x.view(s, i.id)).viewer.canReopen, false);
        assert.equal((await x.view(s, i.id)).viewer.canRate, true);
        w.clock.add(20 * DAY);
        assert.equal((await x.view(s, i.id)).viewer.canRate, false);
      } finally {
        w.clock.reset();
      }
      const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'issues-detail.js'), 'utf8');
      assert.ok(page.includes('data.viewer.canReopen') && page.includes('data.viewer.canRate'), 'the page follows the server windows');
    });

    await check('issues review: an assigned notice is given only for reports the handler still handles', async () => {
      const since = new Date(Date.now() - 3600e3).toISOString();
      const i = await report('student');
      await x.assign(await user('manager'), i.id, { version: i.version, assigneeId: ids.handler2 });
      const mine = async () => (await x.noticesFor(await user('handler2'), since)).filter((n) => n.kind === 'issue_assigned' && n.title.en.includes(i.ref));
      assert.equal((await mine()).length, 1);
      const cur = await db.getIssue(i.id);
      await db.saveIssue({ ...cur, unitId: units.fac2.id }, { expectedVersion: cur.version, events: [] });
      assert.deepEqual(await mine(), []);
    });

    await check('issues review: the daily overdue notice is stamped at midnight in the university time zone', async () => {
      const ER = require('../../server/lib/evaluation/rules');
      const saved = w.settings.getOverrides();
      w.settings.saveOverrides({ ...saved, academics: { ...(saved.academics || {}), timezone: 'Asia/Bangkok' } });
      const keep = x.clock;
      try {
        await report('student');
        const day = ER.dayOf(Date.now() + 30 * 864e5, 'UTC');
        const now = Date.parse(`${day}T23:30:00Z`);
        x.clock = () => now;
        const local = ER.dayOf(now, 'Asia/Bangkok');
        const late = (await x.noticesFor(await user('handler'), new Date(now - 2 * 864e5).toISOString())).filter((n) => n.kind === 'issues_overdue');
        assert.equal(late.length, 1);
        assert.equal(late[0].at, ER.midnightIn(local, 'Asia/Bangkok'));
        assert.equal(late[0].at, `${day}T17:00:00.000Z`);
      } finally {
        x.clock = keep;
        w.settings.saveOverrides(saved);
      }
    });

    await check('issues review: the new-report notice is skipped, not broken, when the new report is taken between the count and the read', async () => {
      const since = new Date(Date.now() - 3600e3).toISOString();
      await report('student');
      const orig = db.listIssues;
      db.listIssues = async (f = {}) => (f.status === 'new' && f.limit === 1 ? [] : orig.call(db, f));
      try {
        const notes = await x.noticesFor(await user('handler'), since);
        assert.ok(!notes.some((n) => n.kind === 'issue_new'));
        assert.ok(Array.isArray(notes));
      } finally {
        db.listIssues = orig;
      }
    });
  } finally {
    w.cleanup();
  }
}

async function issuePostgresReviewChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const pg = require('pg');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `rv${crypto.randomBytes(3).toString('hex')}`;
  let made = [];
  try {
    made = await adapterChecks(check, db, 'postgres', tag);
  } finally {
    await client.query('DELETE FROM scx_issue_events WHERE issue_id IN (SELECT id FROM scx_issues WHERE unit_id = $1)', [`ou_${tag}`]).catch(() => {});
    await client.query('DELETE FROM scx_issues WHERE unit_id = $1', [`ou_${tag}`]).catch(() => {});
    if (made.length) {
      await client.query('DELETE FROM scx_user_roles WHERE user_id = ANY($1::text[])', [made]).catch(() => {});
      await client.query('DELETE FROM scx_users WHERE id = ANY($1::text[])', [made]).catch(() => {});
    }
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { issueReviewChecks, issuePostgresReviewChecks };
