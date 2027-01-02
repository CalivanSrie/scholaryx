'use strict';

const crypto = require('node:crypto');
const S = require('./scale');
const { sealOf, sealOk, carriedOk, signingKey } = require('./digest');
const { targetsOf } = require('./rights');
const { startWithRecord, recordAtStart, saveAll } = require('../workflow/start-with');

const COMPONENT_ID = /^[a-z][a-z0-9_]{0,19}$/;
const MAX_COMPONENTS = 20;
const SHEET_KEYS = new Set(['version', 'mode', 'components', 'cutoffs', 'showScores']);
const SUBMIT_KEYS = new Set(['version', 'digest', 'password', 'code']);
const TYPE = 'grades.sheet';
const SEALED_STEPS = ['submit', 'review', 'approve'];
const newCaseId = () => `wf_${crypto.randomBytes(12).toString('base64url')}`;
const twoDec = (n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-7;

function createSheets(svc) {
  const { db } = svc;

  function blankSheet(section) {
    return {
      sectionId: section.id, termId: section.termId, courseCode: section.courseCode, unitId: section.unitId || null, mode: 'letter', components: [], cutoffs: {},
      showScores: false, status: 'open', version: 0, round: 0, digest: '', scale: null, caseId: null, returned: null, signatures: [], editors: [], deciders: {},
      releaseOn: null, publishedAt: null, publishedBy: null, createdAt: null, updatedAt: null,
    };
  }

  async function createSheet(section, user) {
    try {
      return await db.saveGradeSheet({ ...blankSheet(section), editors: user ? [user.id] : [] }, { expectedVersion: 0 });
    } catch (err) {
      if (!svc.conflict(err)) throw err;
      const now = await db.getGradeSheet(section.id);
      if (!now) throw err;
      throw svc.fail(409, now.status !== 'open' ? 'sheet_locked' : 'sheet_changed');
    }
  }

  function readComponents(list, fields) {
    if (!Array.isArray(list) || list.length > MAX_COMPONENTS) {
      fields.components = 'invalid';
      return [];
    }
    const seen = new Set();
    let total = 0;
    const out = list.map((c, i) => {
      const at = `components.${i}`;
      if (!c || typeof c !== 'object' || Array.isArray(c)) {
        fields[at] = 'invalid';
        return null;
      }
      for (const k of Object.keys(c)) if (!['id', 'name', 'weight', 'max'].includes(k)) fields[`${at}.${k}`] = 'unknown_setting';
      if (typeof c.id !== 'string' || !COMPONENT_ID.test(c.id) || seen.has(c.id)) fields[`${at}.id`] = 'invalid';
      seen.add(c.id);
      const name = { en: svc.text(c.name && c.name.en, 80), th: svc.text(c.name && c.name.th, 80) };
      if (!name.en) fields[`${at}.name`] = 'required';
      if (typeof c.weight !== 'number' || !Number.isFinite(c.weight) || c.weight < 0.01 || c.weight > 100 || !twoDec(c.weight)) fields[`${at}.weight`] = 'invalid';
      if (typeof c.max !== 'number' || !Number.isFinite(c.max) || c.max < 1 || c.max > 1000 || !twoDec(c.max)) fields[`${at}.max`] = 'invalid';
      total += Math.round(Number(c.weight) * 100);
      return { id: c.id, name, weight: c.weight, max: c.max };
    }).filter(Boolean);
    if (out.length && total !== 10000 && !fields.components) fields.components = 'weights_total';
    return out;
  }

  function readCutoffs(value, mode, scale, fields) {
    if (value === undefined || value === null) return {};
    if (typeof value !== 'object' || Array.isArray(value)) {
      fields.cutoffs = 'invalid';
      return {};
    }
    const graded = S.gradedOf(scale);
    const known = new Set([...graded.map((e) => e.letter), 'S']);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (!known.has(k)) fields[`cutoffs.${k}`] = 'invalid';
      else if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100 || !twoDec(v)) fields[`cutoffs.${k}`] = 'invalid';
      else out[k] = v;
    }
    if (mode !== 'su') {
      const cuts = graded.map((e) => (out[e.letter] !== undefined ? out[e.letter] : e.min));
      for (let i = 1; i < cuts.length; i += 1) if (cuts[i] >= cuts[i - 1]) fields.cutoffs = 'cutoffs_order';
    }
    return out;
  }

  function sheetOut(sheet) {
    const key = signingKey(svc.settings);
    const before = (s) => carriedOk(key, s, { sectionId: sheet.sectionId, round: s.round === undefined ? sheet.round : s.round });
    return {
      sectionId: sheet.sectionId, termId: sheet.termId, courseCode: sheet.courseCode, unitId: sheet.unitId, mode: sheet.mode, components: sheet.components, cutoffs: sheet.cutoffs,
      showScores: sheet.showScores, status: sheet.status, version: sheet.version, round: sheet.round, digest: sheet.digest || '', scale: sheet.scale, caseId: sheet.caseId,
      returned: sheet.returned, signatures: (sheet.signatures || []).map((s) => ({ step: s.step, by: s.by, at: s.at, digest: s.digest, seal: s.seal, ...(before(s) ? { beforeKeyChange: true } : {}) })),
      editors: sheet.editors, deciders: sheet.deciders, releaseOn: sheet.releaseOn, publishedAt: sheet.publishedAt, publishedBy: sheet.publishedBy,
      createdAt: sheet.createdAt, updatedAt: sheet.updatedAt,
    };
  }

  function sealsOk(sheet) {
    const list = (sheet.signatures || []).filter((s) => s.round === undefined || s.round === sheet.round);
    if (!list.length) return null;
    const key = signingKey(svc.settings);
    return list.every((s) => s.digest === sheet.digest && sealOk(key, s, { sectionId: sheet.sectionId, round: sheet.round }));
  }

  async function view(user, sectionId) {
    const section = await svc.sectionOr404(sectionId);
    const sheet = (await db.getGradeSheet(section.id)) || blankSheet(section);
    if (!(await svc.rights.canSeeSheet(user, sheet, section, { eligible }))) throw svc.deny(user, section);
    const scale = sheet.status === 'open' || !sheet.scale ? svc.config().scale : sheet.scale;
    const rows = await svc.currentRows(section);
    const currentDigest = await svc.digestOf(section, sheet, scale, rows);
    const course = await db.getCourse(section.courseCode);
    const entries = await svc.entryViews(rows);
    const published = sheet.status === 'published';
    if (published) {
      const live = new Map((await db.listGrades({ sectionId: section.id, status: 'current', limit: 5000 })).map((g) => [g.userId, g.letter]));
      for (const e of entries) e.currentLetter = live.get(e.userId) || null;
    }
    const out = sheetOut(sheet);
    const signers = await svc.namesOf([...new Set(out.signatures.map((s) => s.by))]);
    out.signatures = out.signatures.map((s) => ({ ...s, byName: (signers.get(s.by) || {}).name || '' }));
    return {
      sheet: out,
      section: { id: section.id, section: section.section, courseCode: section.courseCode, courseName: course ? course.name : null, credits: course ? course.credits : null, termId: section.termId },
      entries,
      scale: S.publicScale(scale),
      ...(published ? { changeLetters: [...S.typable(svc.config().scale, sheet.mode)] } : {}),
      currentDigest,
      checks: { digestOk: sheet.digest ? sheet.digest === currentDigest : null, sealsOk: sealsOk(sheet) },
    };
  }

  async function update(user, sectionId, body) {
    const section = await svc.sectionOr404(sectionId);
    await svc.assertEnter(user, section);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!SHEET_KEYS.has(k) && k !== 'password' && k !== 'code') throw svc.invalid({ [k]: 'unknown_setting' });
    if (!Number.isInteger(body.version)) throw svc.invalid({ version: 'invalid' });
    return svc.serial(`sheet:${section.id}`, async () => {
      const stored = await db.getGradeSheet(section.id);
      const sheet = stored || blankSheet(section);
      if (sheet.status !== 'open') throw svc.fail(409, 'sheet_locked');
      if (sheet.version !== body.version) throw svc.fail(409, 'sheet_changed');
      const scale = svc.config().scale;
      const fields = {};
      const mode = body.mode === undefined ? sheet.mode : body.mode;
      if (mode !== 'letter' && mode !== 'su') fields.mode = 'invalid';
      const components = body.components === undefined ? sheet.components : readComponents(body.components, fields);
      const cutoffs = body.cutoffs === undefined ? readCutoffs(sheet.cutoffs, mode, scale, fields) : readCutoffs(body.cutoffs, mode, scale, fields);
      const showScores = body.showScores === undefined ? sheet.showScores : body.showScores;
      if (typeof showScores !== 'boolean') fields.showScores = 'invalid';
      if (Object.keys(fields).length) throw svc.invalid(fields);
      const editors = sheet.editors.includes(user.id) ? sheet.editors : [...sheet.editors, user.id];
      const next = { ...sheet, mode, components, cutoffs, showScores, editors, returned: sheet.returned };
      const audits = [];
      if (JSON.stringify(sheet.components) !== JSON.stringify(components)) audits.push({ by: user.id, sectionId: section.id, what: 'component', from: JSON.stringify(sheet.components).slice(0, 2000), to: JSON.stringify(components).slice(0, 2000) });
      for (const k of ['mode', 'cutoffs', 'showScores']) {
        if (JSON.stringify(sheet[k]) !== JSON.stringify(next[k])) audits.push({ by: user.id, sectionId: section.id, what: 'sheet', from: `${k}:${JSON.stringify(sheet[k])}`, to: `${k}:${JSON.stringify(next[k])}` });
      }
      const moved = Boolean(stored) && (JSON.stringify(sheet.components) !== JSON.stringify(components) || sheet.mode !== mode || JSON.stringify(sheet.cutoffs) !== JSON.stringify(cutoffs));
      const items = moved ? await svc.recomputed(user, section, next, scale) : [];
      const entries = items.length ? [['saveGradeEntries', section.id, { sheetVersion: sheet.version + 1, items, editor: user.id }]] : [];
      let saved;
      let written = [];
      try {
        [saved, written] = await saveAll(db, [['saveGradeSheet', next, { expectedVersion: sheet.version }], ...entries, ...(audits.length ? [['addGradeAudit', audits]] : [])]);
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        throw svc.fail(409, 'sheet_changed');
      }
      if (entries.length && written.some((r) => !r.ok)) await svc.recompute(user, section, saved, scale);
      return { sheet: sheetOut((await db.getGradeSheet(section.id)) || saved) };
    });
  }

  async function submit(user, sectionId, body, { prove }) {
    const section = await svc.sectionOr404(sectionId);
    await svc.assertEnter(user, section);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!SUBMIT_KEYS.has(k)) throw svc.invalid({ [k]: 'unknown_setting' });
    if (!Number.isInteger(body.version)) throw svc.invalid({ version: 'invalid' });
    if (typeof body.digest !== 'string' || !/^[0-9a-f]{64}$/.test(body.digest)) throw svc.invalid({ digest: 'invalid' });
    const e = svc.requireEngine();
    return svc.serial(`sheet:${section.id}`, async () => {
      const stored = await db.getGradeSheet(section.id);
      if (!stored && body.version !== 0) throw svc.fail(409, 'sheet_changed');
      const sheet = stored || blankSheet(section);
      if (sheet.status !== 'open') throw svc.fail(409, 'sheet_locked');
      if (sheet.version !== body.version) throw svc.fail(409, 'sheet_changed');
      const rows = await svc.currentRows(section);
      const missing = rows.filter((r) => r.enrollment === 'enrolled' && !r.letter).length;
      if (!rows.length || missing) throw svc.fail(409, 'incomplete', { missing: rows.length ? missing : 0 });
      const scale = svc.config().scale;
      const digest = await svc.digestOf(section, sheet, scale, rows);
      if (digest !== body.digest) throw svc.fail(409, 'sheet_changed');
      await prove();
      const key = signingKey(svc.settings);
      if (!key) throw svc.fail(503, 'signing_key_missing');
      const at = svc.nowIso();
      const round = (Number(sheet.round) || 0) + 1;
      const caseId = newCaseId();
      const signatures = [{ step: 'submit', by: user.id, at, digest, round, seal: sealOf(key, { sectionId: section.id, round, digest, step: 'submit', by: user.id, at }) }];
      const editors = sheet.editors.includes(user.id) ? sheet.editors : [...sheet.editors, user.id];
      const next = { ...sheet, status: 'submitted', round, scale, digest, caseId, returned: null, signatures, editors, releaseOn: null };
      const reopen = async () => {
        const now = await db.getGradeSheet(section.id);
        if (now && now.caseId === caseId && now.status === 'submitted') await db.saveGradeSheet({ ...now, status: 'open', caseId: null, digest: '', scale: null, signatures: [] }, { expectedVersion: now.version });
      };
      const info = await svc.infoOf(section);
      let saved;
      try {
        saved = await startWithRecord({
          db, step: ['saveGradeSheet', next, { expectedVersion: sheet.version }], record: { ...next, version: sheet.version + 1 }, log: svc.log,
          after: [['addGradeAudit', [{ by: user.id, sectionId: section.id, what: 'sheet', from: 'open', to: 'submitted', caseId }]]],
          start: (save) => e.start({
            id: caseId, type: TYPE, subjectUserId: user.id, createdBy: user.id, unitId: section.unitId || null,
            title: svc.titleOf('sheet', info), payload: { sectionId: section.id, round, count: rows.length, digest }, save: save && save.create,
          }),
          undo: () => reopen().catch(() => {}),
        });
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        throw svc.fail(409, 'sheet_changed');
      }
      if ((await svc.digestOf(section, saved, scale)) !== digest) {
        await e.cancel(caseId, user.id, { authorised: true });
        await reopen();
        throw svc.fail(409, 'sheet_changed');
      }
      svc.audit({ action: 'grade_sheet_submitted', name: `${info.courseCode} ${info.section} ${info.termId}: ${rows.length}` }, user);
      return { sheet: sheetOut((await db.getGradeSheet(section.id)) || saved), caseId };
    });
  }

  async function withdraw(user, sectionId) {
    const section = await svc.sectionOr404(sectionId);
    await svc.assertEnter(user, section);
    const e = svc.requireEngine();
    return svc.serial(`sheet:${section.id}`, async () => {
      const sheet = await db.getGradeSheet(section.id);
      if (!sheet || sheet.status !== 'submitted' || !sheet.caseId) throw svc.fail(409, 'case_closed');
      const c = await db.getCase(sheet.caseId);
      if (!c || c.status !== 'pending') throw svc.fail(409, 'case_closed');
      await e.cancel(c.id, user.id, { authorised: true });
      await reopenFrom(c.id, { by: user.id, to: 'open' });
      return { sheet: sheetOut(await db.getGradeSheet(section.id)) };
    });
  }

  async function reopenFrom(caseId, { by = 'system', returned = null, to = 'open' } = {}) {
    for (let i = 0; i < 4; i += 1) {
      const c = await db.getCase(caseId);
      const sectionId = c && c.payload ? c.payload.sectionId : null;
      const sheet = sectionId ? await db.getGradeSheet(sectionId) : null;
      if (!sheet || sheet.caseId !== caseId || (sheet.status !== 'submitted' && sheet.status !== 'approved')) return null;
      try {
        const [saved] = await saveAll(db, [
          ['saveGradeSheet', { ...sheet, status: to, deciders: decidersOf(sheet, c), returned, releaseOn: null, scale: null, digest: '', signatures: [], caseId: null }, { expectedVersion: sheet.version }],
          ['addGradeAudit', [{ by, sectionId, what: 'sheet', from: sheet.status, to, reason: returned ? String(returned.note || '').slice(0, 300) : '', caseId }]],
        ]);
        return saved;
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
    return null;
  }

  function decidersOf(sheet, c) {
    const out = { ...(sheet.deciders || {}) };
    for (const s of (c && c.steps) || []) {
      for (const d of s.decisions || []) {
        if (d.by && !out[d.by]) out[d.by] = s.stepId;
        if (d.onBehalfOf && !out[d.onBehalfOf]) out[d.onBehalfOf] = s.stepId;
      }
    }
    return out;
  }

  async function eligible(c, user, step = null) {
    if (!user || user.active === false || svc.rights.held(user)) return false;
    const p = c.payload || {};
    const section = typeof p.sectionId === 'string' ? await db.getSection(p.sectionId) : null;
    if (!section) return false;
    if ((section.teacherIds || []).includes(user.id) || await svc.rights.enrolledIn(user.id, section.id)) return false;
    if (!svc.rights.decidesOver(user, section.unitId || null)) return false;
    const sheet = recordAtStart(db, c.id) || await db.getGradeSheet(section.id);
    if (!sheet || sheet.editors.includes(user.id)) return false;
    const targets = targetsOf(c, user, step);
    if (!svc.rights.stepsRight(user, TYPE, targets, section)) return false;
    const had = decidersOf(sheet, c)[user.id];
    return !had || (targets.length > 0 && targets.every((id) => id === had));
  }

  async function guard(c, { action }) {
    const p = c.payload || {};
    const section = typeof p.sectionId === 'string' ? await db.getSection(p.sectionId) : null;
    const sheet = section ? await db.getGradeSheet(section.id) : null;
    if (action === 'cancel') {
      if (!sheet || sheet.caseId !== c.id) throw svc.fail(409, 'grade_sheet_changed');
      return;
    }
    if (!section || !sheet || sheet.status !== 'submitted' || sheet.caseId !== c.id || sheet.round !== p.round || sheet.digest !== p.digest) throw svc.fail(409, 'grade_sheet_changed');
    if ((await svc.digestOf(section, sheet, sheet.scale)) !== p.digest) throw svc.fail(409, 'grade_sheet_changed');
  }

  function lastReturn(c) {
    const h = [...(c.history || [])].reverse().find((x) => x && x.action === 'return');
    return h ? { at: h.at, stepId: h.stepId || null, byName: h.byName || '', note: String(h.note || '').slice(0, 1000) } : { at: svc.nowIso(), stepId: null, byName: '', note: '' };
  }

  async function onDecided(c) {
    const p = c.payload || {};
    const section = typeof p.sectionId === 'string' ? await db.getSection(p.sectionId) : null;
    if (!section) return;
    const sheet = await db.getGradeSheet(section.id);
    if (!sheet || sheet.caseId !== c.id) return;
    if (c.status === 'returned' || c.status === 'rejected') {
      if (sheet.status !== 'submitted') return;
      const saved = await reopenFrom(c.id, { by: 'system', returned: lastReturn(c) });
      if (saved) {
        const info = await svc.infoOf(section);
        svc.audit({ action: 'grade_sheet_returned', name: `${info.courseCode} ${info.section} ${info.termId}` });
        for (const t of await svc.teachersOf(section)) svc.mails.sheetReturned(t, info);
      }
      return;
    }
    if (c.status === 'cancelled') {
      const h = [...(c.history || [])].reverse().find((x) => x && x.action === 'cancelled');
      if (sheet.status === 'submitted') await reopenFrom(c.id, { by: (h && h.by) || c.createdBy });
      return;
    }
    if (c.status !== 'approved') return;
    if (sheet.status === 'submitted') {
      if (sheet.round !== p.round || sheet.digest !== p.digest) throw svc.fail(409, 'grade_sheet_changed');
      const key = signingKey(svc.settings);
      if (!key) throw svc.fail(503, 'signing_key_missing');
      const signatures = [...(sheet.signatures || [])];
      for (const s of c.steps || []) {
        for (const d of s.decisions || []) {
          if (d.action !== 'approve' || signatures.some((x) => x.step === s.stepId && x.by === d.by && x.at === d.at)) continue;
          signatures.push({ step: s.stepId, by: d.by, at: d.at, digest: sheet.digest, round: sheet.round, seal: sealOf(key, { sectionId: section.id, round: sheet.round, digest: sheet.digest, step: s.stepId, by: d.by, at: d.at }) });
        }
      }
      const win = await svc.academics.window(section.termId, 'grade_release', section.unitId || null).catch(() => null);
      await saveAll(db, [
        ['saveGradeSheet', { ...sheet, status: 'approved', signatures, deciders: decidersOf(sheet, c), releaseOn: win && win.startsOn ? win.startsOn : null }, { expectedVersion: sheet.version }],
        ['addGradeAudit', [{ by: 'system', sectionId: section.id, what: 'sheet', from: 'submitted', to: 'approved', caseId: c.id }]],
      ]);
    }
    const now = await db.getGradeSheet(section.id);
    if (now && now.status === 'approved' && (!now.releaseOn || now.releaseOn <= svc.today())) await svc.release(section.id, { by: 'system' });
  }

  return { blankSheet, createSheet, sheetOut, view, update, submit, withdraw, sheetEligible: eligible, sheetGuard: guard, sheetDecided: onDecided, sealsOk, decidersOf, reopenFrom, SEALED_STEPS };
}

module.exports = { createSheets, TYPE };
