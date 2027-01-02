// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { showCheck } = require('../lib/show-site');
const { withEnv, tempSet, silent } = require('./demo-reset-fixes');

const WEEK = 7 * 864e5;
const at = (day, time = '05:00:00') => Date.parse(`${day}T${time}Z`);

function asDemo(fn) {
  const was = process.env.SCX_SITE_MODE_LOCK;
  process.env.SCX_SITE_MODE_LOCK = 'demo';
  try {
    return fn();
  } finally {
    if (was === undefined) delete process.env.SCX_SITE_MODE_LOCK;
    else process.env.SCX_SITE_MODE_LOCK = was;
  }
}

async function demoWeeklyChecks({ check, root }) {
  const shown = showCheck(root, check);
  const clock = require(path.join(root, 'scripts', 'lib', 'demo-clock'));
  const timeline = require(path.join(root, 'scripts', 'lib', 'demo-timeline'));
  const fixture = (...p) => JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', ...p), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-weekly-'));
  try {
    await check('demo clock: the terms follow the date for years ahead, with no gap and no overlap, and match the first sample year day by day', () => {
      const t = clock.terms(at('2026-12-25'));
      assert.deepEqual([t.now.id, t.now.startsOn, t.now.endsOn, t.next.id], ['2569-2', '2026-11-09', '2027-03-19', '2570-1']);
      assert.deepEqual(t.past.map((x) => [x.id, x.startsOn, x.endsOn]), [['2568-1', '2025-06-16', '2025-10-17'], ['2568-2', '2025-11-10', '2026-03-20'], ['2569-1', '2026-06-15', '2026-10-16']]);
      assert.deepEqual(clock.events(t.now).map((e) => e.slice(0, 3).join(' ')), [
        'registration 2026-10-26 2026-11-06', 'add_drop 2026-11-09 2026-11-20', 'classes 2026-11-09 2027-03-05', 'holiday 2026-12-05 2026-12-05', 'holiday 2026-12-31 2027-01-01',
        'midterm 2027-01-04 2027-01-10', 'withdraw 2027-01-11 2027-02-12', 'final 2027-03-08 2027-03-19', 'grade_submission 2027-03-20 2027-03-29', 'grade_release 2027-04-02 2027-04-02',
      ]);
      for (let ms = at('2026-11-09'); ms < at('2040-01-01'); ms += WEEK) {
        const { now, next, past } = clock.terms(ms);
        const today = clock.dayOf(ms);
        assert.ok(now.startsOn <= today && today < next.startsOn && now.endsOn < next.startsOn && past.at(-1).endsOn < now.startsOn, today);
        for (const [, from, to] of clock.events(now)) assert.ok(from <= to, `${today} ${from} ${to}`);
      }
    });

    await shown('demo clock: outside a demo site nothing moves, and on one the years, the growing numbers and the views do, while other numbers stay', () => {
      assert.equal(clock.terms().now.id, '2569-2');
      const page = { title: { th: 'ปีการศึกษา 2570', en: 'Intake 2027, 2,027 books' }, picture: 'x-2027', stats: [{ value: '9,732', label: { en: "bachelor's and master's students" } }, { value: '9', label: { en: 'faculties' } }, { value: '92%', label: { en: 'students' } }] };
      const later = at('2028-07-03');
      assert.deepEqual([clock.shiftYears(page, later), clock.growStats(page, later), timeline.posts(later), timeline.lastWeek(later)], [page, page, [], null]);
      asDemo(() => {
        const moved = clock.growStats(clock.shiftYears(page, later), later);
        assert.deepEqual([moved.title, moved.picture], [{ th: 'ปีการศึกษา 2572', en: 'Intake 2029, 2,027 books' }, 'x-2027']);
        assert.ok(Number(moved.stats[0].value.replace(',', '')) > 9900, moved.stats[0].value);
        assert.deepEqual(moved.stats.slice(1), page.stats.slice(1));
        assert.equal(clock.viewsAfter(100, later, later), 100);
        assert.ok(clock.viewsAfter(100, later, later - 10 * WEEK) > 150);
        assert.equal(clock.grown('140+', 0.1, 52), '150+');
      });
      const known = new Set();
      const walk = (v) => {
        if (!v || typeof v !== 'object') return;
        if (v.value && v.label) known.add(v.label.en);
        Object.values(v).forEach(walk);
      };
      walk(fixture('site', 'site.json'));
      for (const name of fs.readdirSync(path.join(root, 'scripts', 'fixtures', 'site', 'faculties'))) walk(fixture('site', 'faculties', name));
      assert.deepEqual(Object.keys(fixture('timeline', 'growth.json')).filter((k) => !known.has(k)), [], 'every growing number is on a page');
    });

    await shown('demo timeline: the prepared weeks run without a gap to the end of 2571, each with its news in Thai and English and a picture that exists', () => {
      const weeks = fixture('timeline', 'weeks.json');
      const topics = timeline.topicsOf();
      const pictures = fixture('site', 'pictures.json');
      assert.ok(weeks.at(-1).from >= '2028-12-25');
      weeks.forEach((w, i) => {
        assert.equal(new Date(`${w.from}T00:00:00Z`).getUTCDay(), 1, `${w.from} is a Monday`);
        if (i) assert.equal(w.from, clock.plus(weeks[i - 1].from, 7));
        assert.ok(topics[w.topic], `${w.from}: ${w.topic}`);
        for (const key of ['library', 'requests', 'activities', 'repairs']) assert.ok(Number.isInteger(w[key]) && w[key] > 0, `${w.from} ${key}`);
      });
      for (const [key, x] of Object.entries(topics)) {
        assert.ok(pictures[x.picture] && fs.existsSync(path.join(root, 'scripts', 'fixtures', 'site', 'media', `${x.picture}.webp`)), `${key}: ${x.picture}`);
        for (const part of [x.title, x.text]) assert.ok(part.th && part.en && /[ก-๙]/.test(part.th) && !/[ก-๙]/.test(part.en), key);
      }
    });

    await shown('demo timeline: no story is told twice in any year, no two stories share a picture, and the covers of the weekly summaries are not used in another year or on another page', () => {
      const weeks = fixture('timeline', 'weeks.json');
      const topics = timeline.topicsOf();
      const elsewhere = [fixture('site', 'site.json'), ...fs.readdirSync(path.join(root, 'scripts', 'fixtures', 'site', 'faculties')).map((name) => fixture('site', 'faculties', name))].map((x) => JSON.stringify(x)).join('');
      assert.equal(new Set(weeks.map((w) => w.topic)).size, weeks.length, 'every week has a story of its own');
      const told = weeks.map((w) => topics[w.topic]);
      for (const part of ['picture', 'title', 'text']) assert.equal(new Set(told.map((x) => JSON.stringify(x[part]))).size, weeks.length, part);
      const covers = new Map();
      for (const w of weeks) covers.set(timeline.coverOf(w, weeks), (covers.get(timeline.coverOf(w, weeks)) || new Set()).add(w.from.slice(0, 4)));
      assert.ok([...covers.values()].every((years) => years.size === 1), 'a cover belongs to one year');
      const pictures = fixture('site', 'pictures.json');
      for (const name of [...covers.keys(), ...told.map((x) => x.picture)]) {
        assert.ok(!elsewhere.includes(`"${name}"`), `${name} is on another page`);
        assert.ok(pictures[name] && pictures[name].th && pictures[name].en, `${name} has a description`);
      }
      const bytes = [...covers.keys(), ...told.map((x) => x.picture)].map((name) => fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'site', 'media', `${name}.webp`)).toString('base64'));
      assert.equal(new Set(bytes).size, bytes.length, 'no picture file twice under two names');
    });

    await shown('demo timeline: a week appears on the Monday after it, what was shown before keeps its place, date and words, and the box of last week goes away when no more weeks are prepared', () => {
      asDemo(() => {
        assert.deepEqual([timeline.posts(at('2026-12-13', '19:59:00')).length, timeline.posts(at('2026-12-13', '20:01:00')).length], [2, 4], 'at three in the morning in Bangkok');
        let before = [];
        for (const day of ['2026-12-25', '2027-03-29', '2027-12-28', '2028-12-31', '2030-01-15']) {
          const now = timeline.posts(at(day)).map(({ views, ...post }) => post);
          assert.ok(now.length >= before.length);
          assert.deepEqual(now.slice(0, before.length).map((p) => [p.key, p.at, p.title]), before.map((p) => [p.key, p.at, p.title]), day);
          assert.doesNotMatch(JSON.stringify(now), /\{\w+\}|undefined|NaN/);
          assert.ok(now.every((p) => p.at <= at(day)));
          before = now;
        }
        assert.equal(before.length, fixture('timeline', 'weeks.json').length * 2, 'every prepared week can be read back');
        assert.equal(timeline.lastWeek(at('2028-12-26')).title.en, 'Last week (18–24 December 2028)');
        assert.equal(timeline.lastWeek(at('2026-12-08')).title.th, 'สัปดาห์ที่ผ่านมา (30 พฤศจิกายน – 6 ธันวาคม 2569)');
        assert.equal(timeline.lastWeek(at('2027-01-05')).title.en, 'Last week (28 December 2026 – 3 January 2027)');
        assert.equal(timeline.lastWeek(at('2030-01-15')), null);
      });
    });

    await shown('demo website: as the weeks go by news is only added; an address keeps its story, nothing is published again a year later, and the front slides and the pinned news lead to the newest story of their kind', () => {
      const { writePosts } = require(path.join(root, 'scripts', 'demo-website'));
      const { createSitePages } = require(path.join(root, 'server', 'lib', 'site-pages'));
      const site = fixture('site', 'site.json');
      const made = (day) => asDemo(() => {
        const dir = path.join(tmp, day);
        fs.mkdirSync(dir, { recursive: true });
        const pages = createSitePages(dir, { renumber: false });
        const { slides } = writePosts(pages, site, at(day));
        return { posts: new Map(pages.list({}).map((p) => [p.slug, p])), slides, home: pages.get('index') };
      });
      const [early, later] = [made('2027-01-15'), made('2028-01-10')];
      assert.ok(later.posts.size > early.posts.size + 90);
      for (const [slug, post] of early.posts) {
        if (slug === 'index') continue;
        const same = later.posts.get(slug);
        assert.deepEqual([same.title, same.createdAt, same.summary], [post.title, post.createdAt, post.summary], `address ${slug}`);
      }
      const titles = [...later.posts.values()].map((p) => p.title.th);
      assert.equal(new Set(titles).size, titles.length, 'no title twice');
      const pinned = (x) => [...x.posts.values()].filter((p) => p.pinned).map((p) => `/edu/${p.slug}`).sort();
      assert.equal(pinned(early).length, site.posts.filter((p) => p.pinned).length);
      const leading = later.slides.filter((_, i) => site.slides[i].post).map((s) => s.link).sort();
      assert.deepEqual(pinned(later), leading);
      for (const [i, s] of site.slides.entries()) if (s.post) assert.notEqual(later.slides[i].link, early.slides[i].link, s.title.en);
      const students = (home) => home.blocks.find((b) => b.type === 'stats').stats[0].value;
      assert.notEqual(students(later.home), students(early.home));
      assert.equal(early.home.blocks.filter((b) => b.type === 'stats').length, 2, 'the figures of last week stand on the home page');
    });

    await check('demo weekly renewal: a new week makes the data again once, a failure or a stop brings last week back, and the same week is left alone', async () => {
      const sm = require('../../server/lib/site-mode');
      const dr = require('../../server/lib/demo-reset');
      const d = tempSet(path.join(tmp, 'renew'));
      const fakeRoot = path.join(tmp, 'renew', 'root');
      const script = path.join(fakeRoot, 'scripts', 'demo-try.js');
      fs.mkdirSync(path.dirname(script), { recursive: true });
      const works = (word) => fs.writeFileSync(script, `require('node:fs').writeFileSync(require('node:path').join(process.env.SCX_SITE_DIR, 'word.txt'), ${JSON.stringify(word)});\n`);
      const config = { root: fakeRoot, app: {}, database: { adapter: 'json', json: { file: d.json } } };
      await withEnv(d.env, async () => {
        const word = () => fs.readFileSync(path.join(sm.paths('demo', config).site, 'word.txt'), 'utf8');
        const kept = `${sm.demoDir()}.last-week`;
        const manifest = path.join(sm.demoDir(), 'snapshot', 'manifest.json');
        const older = () => fs.writeFileSync(manifest, JSON.stringify({ ...sm.manifestOf(), createdAt: new Date(Date.now() - 8 * 864e5).toISOString() }));
        works('first');
        await dr.prepareDemo(config, { log: silent });
        assert.equal(dr.weekPassed(), false);
        assert.deepEqual(await dr.renewDemo(config, { log: silent }), { renewed: false });

        works('second');
        older();
        assert.equal(dr.weekPassed(), true);
        assert.deepEqual(await dr.renewDemo(config, { log: silent }), { renewed: true });
        assert.deepEqual([word(), dr.weekPassed(), fs.existsSync(kept)], ['second', false, false]);

        fs.writeFileSync(script, 'process.exit(1);\n');
        older();
        fs.writeFileSync(path.join(sm.paths('demo', config).site, 'word.txt'), 'changed by a visitor');
        assert.deepEqual(await dr.renewDemo(config, { log: silent }), { renewed: false });
        assert.deepEqual([word(), dr.weekPassed(), fs.existsSync(kept), dr.halfRestored(config), fs.existsSync(`${sm.demoDir()}.preparing`)], ['second', true, false, false, false], 'last week is in use and is due again');
        assert.equal(fs.existsSync(sm.paths('demo', config).json), true);

        const stop = new AbortController();
        const warmUp = async () => {
          stop.abort();
          throw new sm.SiteModeError('stopping');
        };
        assert.equal(await dr.renewDemo(config, { log: silent, signal: stop.signal, warmUp }).then(() => 'ok', (err) => err.code), 'stopping');
        assert.equal(fs.existsSync(kept), true);
        assert.equal(await dr.putLastWeekBack(config), true);
        assert.equal(dr.halfRestored(config), true, 'the start puts the database back too');
        await dr.restoreDemo(config, { log: silent });
        assert.deepEqual([word(), await dr.putLastWeekBack(config), fs.existsSync(kept)], ['second', false, false]);
      });
    });

    await check('demo weekly renewal: the starting data names the term of the day, and in the first sample term the plain file is used', () => {
      const text = fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'seed.json'), 'utf8');
      assert.equal(clock.datedSeed(text, at('2026-12-25')), '');
      const later = clock.datedSeed(text, at('2028-07-03'));
      assert.ok(later.includes('2571/1') && !later.includes('2569/2'));
      JSON.parse(later);
    });

    await check('demo try buttons: a random person of the position asked for, or of any position but the admin, and the lead account without asking', () => {
      const { createDemoGuard } = require('../../server/lib/demo-guard');
      const { positionOf, samplePasswordOf, publicPasswordOf } = require('../../server/lib/demo-accounts');
      const guard = createDemoGuard({ access: { holdsAdminRights: () => false }, protectedIds: ['a', 'b', 'c', 'd'], quickTry: ['student', 'teacher', 'admin'], uploadBytes: 1, quotaBytes: 1 });
      assert.equal(guard.quickTryPerson('any'), '');
      for (const [position, id] of [['student', 'a'], ['student', 'b'], ['teacher', 'c'], ['teacher', 'd']]) guard.addQuickTryPerson(position, id);
      const draw = (who) => new Set(Array.from({ length: 300 }, () => guard.quickTryPerson(who)));
      assert.deepEqual([[...draw('student')].sort(), [...draw('any')].sort(), [...draw('admin')], [...draw('nobody')]], [['a', 'b'], ['a', 'b', 'c', 'd'], [''], ['']]);
      assert.deepEqual([{ studentId: 'approver-004', role: 'registrar' }, { studentId: '66010001', role: 'student' }, { studentId: 'admin', role: 'admin' }].map(positionOf), ['approver', 'student', '']);
      assert.equal(samplePasswordOf({ studentId: 'teacher-009', role: 'teacher' }), publicPasswordOf('teacher-001'));
      assert.equal(samplePasswordOf({ studentId: 'x', role: 'dean' }), '');
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { demoWeeklyChecks };
