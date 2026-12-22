'use strict';

const crypto = require('node:crypto');

const REASONS = ['intended', 'external', 'later'];
const IGNORE_ID = /^qi_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 365;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const realDate = (v) => typeof v === 'string' && DATE.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

module.exports = function ignores(svc) {
  const { db } = svc;

  const plain = (body, allowed) => {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const fields = {};
    for (const k of Object.keys(given)) if (!allowed.includes(k)) fields[k] = 'unknown_field';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return given;
  };

  function readIgnore(body) {
    const given = plain(body, ['ref', 'reason', 'until']);
    const fields = {};
    const ref = typeof given.ref === 'string' ? given.ref.normalize('NFC') : '';
    if (!ref || ref.length > 300 || CONTROL.test(ref)) fields.ref = ref ? 'invalid' : 'required';
    if (!REASONS.includes(given.reason)) fields.reason = given.reason ? 'invalid' : 'required';
    const today = svc.today();
    if (!realDate(given.until)) fields.until = given.until ? 'invalid' : 'required';
    else if (given.until < today) fields.until = 'past';
    else if (given.until > addDays(today, MAX_DAYS)) fields.until = 'too_far';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { ref, reason: given.reason, until: given.until };
  }

  svc.ignore = async (viewer, key, body) => {
    svc.requireViewer(viewer);
    const check = svc.checks.get(key);
    if (!check || !svc.live(check)) throw svc.fail(404, 'not_found');
    const { ref, reason, until } = readIgnore(body);
    const found = (await check.list(svc, viewer, { unitIds: null, refs: [ref], ignored: 'all', limit: 1, offset: 0 })).items[0];
    if (!found || !svc.visible(viewer, check, found.unitId || svc.rootId())) throw svc.fail(404, 'not_found');
    if (found.ignore) throw svc.fail(409, 'already_ignored');
    const old = await db.findQualityIgnore(check.key, ref);
    const row = { id: old ? old.id : `qi_${crypto.randomUUID()}`, check: check.key, ref, reason, until, unitId: found.unitId || svc.rootId(), by: viewer.id, at: svc.nowIso() };
    let saved;
    try {
      saved = await db.saveQualityIgnore(row, { expectedVersion: old ? old.version : 0 });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'ignore_changed');
      throw err;
    }
    svc.audit({ action: 'quality_item_ignored', name: `${check.key} ${ref} ${reason} ${until}` }, viewer);
    return { ignore: { ...svc.ignoreView(saved), check: check.key, ref } };
  };

  svc.removeIgnore = async (viewer, id, body) => {
    svc.requireViewer(viewer);
    if (typeof id !== 'string' || !IGNORE_ID.test(id)) throw svc.fail(404, 'not_found');
    const { version } = plain(body, ['version']);
    const row = await db.getQualityIgnore(id);
    const check = row ? svc.checks.get(row.check) : null;
    if (!row || !svc.visible(viewer, check, row.unitId || svc.rootId())) throw svc.fail(404, 'not_found');
    if (!Number.isInteger(version) || version < 1) throw svc.invalid({ version: 'required' });
    let gone;
    try {
      gone = await db.deleteQualityIgnore(id, { expectedVersion: version });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'ignore_changed');
      throw err;
    }
    if (!gone) throw svc.fail(404, 'not_found');
    svc.audit({ action: 'quality_ignore_removed', name: `${row.check} ${row.ref}` }, viewer);
    return { ok: true };
  };

  svc.REASONS = REASONS;
};
