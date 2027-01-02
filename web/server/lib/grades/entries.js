'use strict';

const { sheetDigest } = require('./digest');
const S = require('./scale');

const MAX_ITEMS = 200;
const MAX_REASON = 300;
const ITEM_KEYS = new Set(['userId', 'version', 'scores', 'letter', 'reason']);
const FIXED = { withdrawn: 'W', audit: 'AU' };

function createEntries(svc) {
  const { db } = svc;

  async function rosterOf(section) {
    const list = await db.listSectionEnrollments({ sectionId: section.id });
    return new Map(list.filter((e) => e.status !== 'waitlisted').map((e) => [e.userId, e]));
  }

  const blank = (userId) => ({ userId, scores: {}, total: null, proposed: null, letter: null, override: false, reason: '', version: 0 });

  function rowsOf(roster, entries) {
    const byUser = new Map(entries.map((e) => [e.userId, e]));
    return [...roster.values()].map((enr) => {
      const e = byUser.get(enr.userId) || blank(enr.userId);
      const fixed = FIXED[enr.status];
      return fixed
        ? { userId: enr.userId, enrollment: enr.status, scores: {}, total: null, proposed: null, letter: fixed, override: false, reason: '', version: e.version || 0 }
        : { userId: enr.userId, enrollment: enr.status, scores: e.scores || {}, total: e.total === undefined ? null : e.total, proposed: e.proposed || null, letter: e.letter || null, override: e.override === true, reason: e.reason || '', version: e.version || 0 };
    }).sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
  }

  async function currentRows(section) {
    return rowsOf(await rosterOf(section), await db.listGradeEntries(section.id));
  }

  async function digestOf(section, sheet, scale, rows = null) {
    const course = await db.getCourse(section.courseCode);
    return sheetDigest({ section, credits: course ? Number(course.credits) : null, sheet, scale, rows: rows || await currentRows(section) });
  }

  async function namesOf(ids) {
    const out = new Map();
    if (typeof db.listUsers === 'function' && ids.length) {
      for (let i = 0; i < ids.length; i += 500) {
        for (const u of await db.listUsers({ ids: ids.slice(i, i + 500), limit: 500 })) out.set(u.id, u);
      }
    }
    for (const id of ids) if (!out.has(id)) out.set(id, await db.findUserById(id));
    return out;
  }

  async function entryViews(rows) {
    const users = await namesOf(rows.map((r) => r.userId));
    return rows.map((r) => {
      const u = users.get(r.userId);
      return {
        userId: r.userId, studentId: u ? u.studentId || '' : '', name: u ? u.name || '' : '', enrollment: r.enrollment, scores: r.scores, total: r.total,
        proposed: r.proposed, letter: r.letter, override: r.override, reason: r.reason, version: r.version,
      };
    });
  }

  async function computeEntry(math, sheet, scale, base, item) {
    const scores = { ...(base.scores || {}) };
    const ids = new Set(sheet.components.map((c) => c.id));
    for (const k of Object.keys(scores)) if (!ids.has(k)) delete scores[k];
    if (item && item.scores) for (const [k, v] of Object.entries(item.scores)) scores[k] = v;
    const total = math.courseTotal(sheet.components, scores);
    const proposed = sheet.components.length ? math.proposeLetter(total, sheet.cutoffs, scale, sheet.mode) : null;
    const allowed = S.typable(scale, sheet.mode);
    let letter;
    if (item && item.letter !== undefined) letter = item.letter === null ? proposed : item.letter;
    else if (base.override && base.letter && allowed.has(base.letter)) letter = base.letter;
    else letter = proposed || (base.letter && allowed.has(base.letter) && !sheet.components.length ? base.letter : null);
    const override = sheet.components.length > 0 && letter !== null && letter !== proposed;
    const reason = override ? (item && item.reason !== undefined ? item.reason : base.reason || '') : '';
    return { userId: base.userId, scores, total, proposed, letter, override, reason };
  }

  function readItems(body, sheet, scale, roster) {
    const fields = {};
    const items = body.items;
    if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) throw svc.invalid({ items: 'invalid' });
    const seen = new Set();
    const allowed = S.typable(scale, sheet.mode);
    const comps = new Map(sheet.components.map((c) => [c.id, c]));
    const out = items.map((it, i) => {
      const at = `items.${i}`;
      if (!it || typeof it !== 'object' || Array.isArray(it)) {
        fields[at] = 'invalid';
        return null;
      }
      for (const k of Object.keys(it)) if (!ITEM_KEYS.has(k)) fields[`${at}.${k}`] = 'unknown_setting';
      if (typeof it.userId !== 'string' || !roster.has(it.userId) || seen.has(it.userId)) fields[`${at}.userId`] = 'invalid';
      seen.add(it.userId);
      if (!Number.isInteger(it.version) || it.version < 0) fields[`${at}.version`] = 'invalid';
      const enr = roster.get(it.userId);
      if (enr && FIXED[enr.status] && (it.letter !== undefined || it.scores !== undefined)) throw svc.fail(400, 'letter_not_allowed');
      if (it.scores !== undefined) {
        if (!it.scores || typeof it.scores !== 'object' || Array.isArray(it.scores)) fields[`${at}.scores`] = 'invalid';
        else {
          for (const [k, v] of Object.entries(it.scores)) {
            const c = comps.get(k);
            if (!c) fields[`${at}.scores.${k}`] = 'invalid';
            else if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > c.max || Math.abs(Math.round(v * 100) - v * 100) > 1e-7)) fields[`${at}.scores.${k}`] = 'invalid';
          }
        }
      }
      if (it.letter !== undefined && it.letter !== null && (typeof it.letter !== 'string' || !allowed.has(it.letter))) throw svc.fail(400, 'letter_not_allowed');
      if (it.reason !== undefined && (typeof it.reason !== 'string' || it.reason.length > MAX_REASON)) fields[`${at}.reason`] = 'invalid';
      return { ...it, reason: typeof it.reason === 'string' ? it.reason.normalize('NFC').trim() : undefined };
    });
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return out;
  }

  function auditRows(user, section, before, after) {
    const rows = [];
    const keys = new Set([...Object.keys(before.scores || {}), ...Object.keys(after.scores || {})]);
    for (const k of keys) {
      const a = before.scores ? before.scores[k] : undefined;
      const b = after.scores ? after.scores[k] : undefined;
      if ((a === undefined ? null : a) === (b === undefined ? null : b)) continue;
      rows.push({ by: user.id, sectionId: section.id, userId: after.userId, what: 'score', from: a === undefined || a === null ? null : `${k}:${a}`, to: b === undefined || b === null ? null : `${k}:${b}` });
    }
    if ((before.letter || null) !== (after.letter || null)) {
      rows.push({ by: user.id, sectionId: section.id, userId: after.userId, what: 'letter', from: before.letter || null, to: after.letter || null, reason: after.reason || '' });
    }
    return rows;
  }

  async function writeEntries(user, section, sheet, scale, list) {
    const math = await S.loadMath();
    const current = new Map((await db.listGradeEntries(section.id)).map((e) => [e.userId, e]));
    const planned = [];
    for (const it of list) {
      const base = current.get(it.userId) || blank(it.userId);
      const next = await computeEntry(math, sheet, scale, base, it);
      if (next.override && !next.reason) throw svc.fail(400, 'reason_required');
      planned.push({ base, next, expected: it.version });
    }
    const kept = typeof db.saveTogether === 'function';
    let results;
    try {
      results = await db.saveGradeEntries(section.id, {
        sheetVersion: sheet.version,
        editor: user.id,
        items: planned.map((p) => ({ entry: { ...p.next, updatedBy: user.id }, expectedVersion: p.expected, ...(kept ? { audit: auditRows(user, section, p.base, p.next) } : {}) })),
      });
    } catch (err) {
      if (!svc.conflict(err)) throw err;
      const now = await db.getGradeSheet(section.id);
      throw svc.fail(409, now && now.status !== 'open' ? 'sheet_locked' : 'sheet_changed');
    }
    if (kept) return results;
    const audits = [];
    results.forEach((r, i) => {
      if (r.ok) audits.push(...auditRows(user, section, planned[i].base, planned[i].next));
    });
    if (audits.length) await db.addGradeAudit(audits);
    return results;
  }

  async function saveEntries(user, sectionId, body) {
    const section = await svc.sectionOr404(sectionId);
    await svc.assertEnter(user, section);
    if (!body || typeof body !== 'object' || !Number.isInteger(body.sheetVersion)) throw svc.invalid({ sheetVersion: 'invalid' });
    for (const k of Object.keys(body)) if (!['sheetVersion', 'items'].includes(k)) throw svc.invalid({ [k]: 'unknown_setting' });
    return svc.serial(`sheet:${section.id}`, async () => {
      let sheet = await db.getGradeSheet(section.id);
      if (sheet && sheet.status !== 'open') throw svc.fail(409, 'sheet_locked');
      if ((sheet ? sheet.version : 0) !== body.sheetVersion) throw svc.fail(409, 'sheet_changed');
      const scale = svc.config().scale;
      const roster = await rosterOf(section);
      const list = readItems(body, sheet || svc.blankSheet(section), scale, roster);
      if (!sheet) sheet = await svc.createSheet(section, user);
      const results = await writeEntries(user, section, sheet, scale, list);
      const rows = rowsOf(roster, await db.listGradeEntries(section.id));
      const views = new Map((await entryViews(rows)).map((v) => [v.userId, v]));
      return {
        sheetVersion: sheet.version,
        results: results.map((r) => (r.ok ? { userId: r.userId, ok: true, version: r.version, entry: views.get(r.userId) || null } : { userId: r.userId, ok: false, error: r.error, current: views.get(r.userId) || null })),
      };
    });
  }

  async function recomputed(user, section, sheet, scale) {
    const math = await S.loadMath();
    const roster = await rosterOf(section);
    const list = await db.listGradeEntries(section.id);
    const items = [];
    for (const e of list) {
      if (!roster.has(e.userId) || FIXED[roster.get(e.userId).status]) continue;
      const next = await computeEntry(math, sheet, scale, e, null);
      if (JSON.stringify([next.scores, next.total, next.proposed, next.letter, next.override, next.reason]) === JSON.stringify([e.scores || {}, e.total === undefined ? null : e.total, e.proposed || null, e.letter || null, e.override === true, e.reason || ''])) continue;
      items.push({ entry: { ...next, updatedBy: user.id }, expectedVersion: e.version });
    }
    return items;
  }

  async function recompute(user, section, sheet, scale) {
    const items = await recomputed(user, section, sheet, scale);
    if (!items.length) return [];
    try {
      return await db.saveGradeEntries(section.id, { sheetVersion: sheet.version, items, editor: user.id });
    } catch (err) {
      if (!svc.conflict(err)) throw err;
      return [];
    }
  }

  return { rosterOf, rowsOf, currentRows, digestOf, entryViews, saveEntries, writeEntries, recompute, recomputed, namesOf, FIXED };
}

module.exports = { createEntries, MAX_ITEMS, FIXED };
