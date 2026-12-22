'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { assignmentsWorld } = require('./assignments');
const testFiles = require('../lib/test-files');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });

async function assignmentFixChecks({ check, root }) {
  const w = await assignmentsWorld(root);
  const { x, db, ids, user, refused, section, iso } = w;
  const draftBody = (extra = {}) => ({ title: 'Fix work', instructions: 'Write.', dueAt: iso(2 * DAY), lateUntil: iso(4 * DAY), latePenaltyPercent: 10, maxScore: 20, maxFiles: 2, allowText: true, ...extra });
  try {
    const s1 = await section('AS101', { students: ['student', 'student2', 'student3'], teachers: ['teacher'] });

    await check('assignment fix: a held student gets 404 on their assignment list and no own flag, and the list is back when the hold ends', async () => {
      const t = await user('teacher');
      const a = (await x.create(t, s1.id, draftBody())).assignment;
      await x.publish(t, a.id, { version: a.version });
      assert.equal((await x.me(await user('student'), q({ status: 'all' }))).total, 1);
      assert.equal((await x.session(await user('student'))).own, true);
      w.access.useHolds((u) => (u && u.id === ids.student ? Date.now() + HOUR : 0));
      try {
        const held = await user('student');
        await refused(x.me(held, q({ status: 'all' })), 'not_found', 404);
        await refused(x.view(held, a.id), 'not_found', 404);
        assert.equal((await x.session(held)).own, false);
      } finally {
        w.access.useHolds(() => 0);
      }
      assert.equal((await x.me(await user('student'), q({ status: 'all' }))).total, 1);
      assert.equal((await x.session(await user('student'))).own, true);
    });

    await check('assignment fix: the edit button loads the full assignment so the attachments show and stay, and the teacher view of one assignment carries their names', async () => {
      const t = await user('teacher');
      const up = (await x.upload(t, s1.id, testFiles.PDF.ok, 'brief.pdf')).file;
      const a = (await x.create(t, s1.id, draftBody({ attachmentIds: [up.id] }))).assignment;
      const listed = (await x.sectionView(t, s1.id, q())).items.find((i) => i.id === a.id);
      assert.equal(listed.attachments, undefined);
      const full = await x.view(t, a.id);
      assert.deepEqual(full.assignment.attachments.map((f) => f.name), ['brief.pdf']);
      const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'assignments-teach.js'), 'utf8');
      assert.ok(/btn\(t\('assignments\.edit'\), async \(\) => \{\s*const full = await api\(`\/assignments\/\$\{enc\(a\.id\)\}`\);\s*work\.replaceChildren\(editor\(view, full\.assignment/.test(page));
    });

    await check('assignment fix: a date field that was not touched hands back the stored time with its seconds, and saving an edit with those times unchanged is accepted', async () => {
      const t = await user('teacher');
      const due = new Date(Date.now() + 2 * DAY + 45678).toISOString();
      const late = new Date(Date.now() + 4 * DAY + 12345).toISOString();
      const a = (await x.create(t, s1.id, draftBody({ dueAt: due, lateUntil: late }))).assignment;
      const p = (await x.publish(t, a.id, { version: a.version })).assignment;
      const body = { version: p.version, title: 'Renamed', dueAt: due, lateUntil: late };
      assert.equal((await x.update(t, p.id, body)).assignment.dueAt, due);
      const cut = (iso) => `${iso.slice(0, 16)}:00.000Z`;
      assert.equal((await refused(x.update(t, p.id, { ...body, version: p.version + 1, dueAt: cut(due) }), 'invalid_fields')).fields.dueAt, 'not_earlier');
      const common = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'assignments-common.js'), 'utf8');
      assert.ok(common.includes('iso && date.value === v.date && time.value === v.time ? iso : zonedIso('));
    });

    await check('assignment fix: the 20 unused files are counted per person over all their sections, and an upload reads only the submissions of the uploader', async () => {
      const s2 = await section('AS102', { students: ['student2'], teachers: ['teacher2'] });
      const st = await user('student2');
      const list = db.listSubmissions;
      const seen = [];
      db.listSubmissions = async (filter) => {
        seen.push(filter);
        return list.call(db, filter);
      };
      try {
        for (let i = 0; i < 10; i += 1) await x.upload(st, s1.id, testFiles.WEBP.lossy, `a${i}.webp`);
        for (let i = 0; i < 10; i += 1) await x.upload(st, s2.id, testFiles.WEBP.lossy, `b${i}.webp`);
        await refused(x.upload(st, s1.id, testFiles.WEBP.lossy, 'c.webp'), 'too_many_files', 409);
        await refused(x.upload(st, s2.id, testFiles.WEBP.lossy, 'c.webp'), 'too_many_files', 409);
      } finally {
        db.listSubmissions = list;
      }
      assert.ok(seen.length > 0 && seen.every((f) => f.userId === ids.student2 && !f.assignmentIds));
      await x.upload(await user('student3'), s1.id, testFiles.WEBP.lossy, 'other.webp');
    });

    await check('assignment fix: the handed-in and missing counts of a section leave out students who withdrew, in the section list and in the one-assignment view', async () => {
      const t = await user('teacher');
      const s3 = await section('AS201', { students: ['student', 'student2', 'student3'], teachers: ['teacher'] });
      const a = (await x.create(t, s3.id, draftBody({ lateUntil: null }))).assignment;
      await x.publish(t, a.id, { version: a.version });
      for (const who of ['student', 'student2']) await x.submitWork(await user(who), a.id, { version: 0, text: 'done' });
      const row = async () => (await x.sectionView(t, s3.id, q())).items.find((i) => i.id === a.id).counts;
      assert.deepEqual([(await row()).students, (await row()).submitted, (await row()).missing], [3, 2, 1]);
      await db.setEnrollment({ ...(await db.listSectionEnrollments({ sectionId: s3.id, userId: ids.student2 }))[0], status: 'withdrawn' });
      const after = await row();
      assert.deepEqual([after.students, after.submitted, after.missing], [2, 1, 1]);
      assert.equal((await x.view(t, a.id)).counts.submitted, 1);
      const both = await db.submissionCounts([a.id]);
      assert.equal(both[0].submitted, 2);
      assert.equal((await db.submissionCounts([a.id], { userIds: [ids.student] }))[0].submitted, 1);
    });

    await check('assignment fix: the scoring page sends scores in requests under the 64 KB body limit, in order and with every item once', async () => {
      const { batches } = await import(pathToFileURL(path.join(root, 'public', 'js', 'pages', 'assignments-batch.js')).href);
      const thai = 'ก'.repeat(2000);
      const items = Array.from({ length: 200 }, (_, i) => ({ userId: `u${i}`, version: 1, score: 10, feedback: thai }));
      const parts = batches(items);
      assert.ok(parts.length > 1);
      for (const part of parts) assert.ok(Buffer.byteLength(JSON.stringify({ items: part })) < 64 * 1024);
      assert.deepEqual(parts.flat().map((i) => i.userId), items.map((i) => i.userId));
      assert.equal(batches([]).length, 0);
      assert.equal(batches(items.slice(0, 3).map((i) => ({ ...i, feedback: 'ok' }))).length, 1);
      const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'assignments-scoring.js'), 'utf8');
      assert.ok(page.includes('for (const part of batches(items))'));
    });

    await check('assignment fix: the scoring grid moves between the rows that have a score box even when a withdrawn row has none', async () => {
      const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'assignments-scoring.js'), 'utf8');
      assert.ok(page.includes('const at = inputs.length;'));
      assert.ok(page.includes('inputs[at + step]'));
      assert.ok(!page.includes('inputs[i + step]'));
      assert.ok(page.indexOf('const at = inputs.length;') < page.indexOf('inputs.push(score)'));
    });

    await check('assignment fix: saving scores or returning work refreshes the section counts and the grade sheet panel and keeps the open submissions panel', async () => {
      const scoring = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'assignments-scoring.js'), 'utf8');
      const teach = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'assignments-teach.js'), 'utf8');
      assert.equal(scoring.split('onScored();').length - 1, 3);
      assert.ok(teach.includes("const work = keep || h('div', { class: 'asg-work' });"));
      assert.ok(teach.includes('const refresh = () => sectionPanel(box, sectionId, { offset, keep: work }).catch(fail);'));
      assert.equal(teach.split('() => reload(), refresh)').length - 1, 2);
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { assignmentFixChecks };
