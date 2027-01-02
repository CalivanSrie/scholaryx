'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const F = require('./fields');
const R = require('./rights');
const S = require('./store');
const { customLists } = require('./lists');
const { createCaseRights, needsOf } = require('./case-rights');
const { createConsent, hasConsent, consentView, lacking } = require('./consent');
const { createEmailConfirm } = require('./email-confirm');
const { createQuality } = require('./quality');
const { createEvidenceStore } = require('./evidence');
const { turnFor } = require('../upload-quota');
const { subjectUnit } = require('../workflow/types');
const phones = require('./phones');
const academics = require('../academics/rules');
const { assertOwnOpen } = require('../protected-holds');

const RESULT_KEYS = ['creditsCounted', 'creditsEarned', 'gpax'];
const DB_METHODS = ['getStudentRecord', 'listStudentRecords', 'saveStudentRecord', 'createRecordChange', 'getRecordChange', 'listRecordChanges',
  'updateRecordChange', 'applyRecordChange', 'addRecordHistory', 'listRecordHistory', 'addRecordView', 'listRecordViews'];
const TYPES = { change: 'record.change', evidence: 'record.evidence', sensitive: 'record.sensitive', registry: 'record.registry', import: 'record.import' };
const CLOSED_AS = { rejected: 'rejected', returned: 'returned', cancelled: 'withdrawn' };
const CHANGE_ID = /^rc_[A-Za-z0-9_-]{16}$/;
const NAME_KEYS = new Set(['name.th', 'name.en']);
const CONFIRMED_KEY = 'email.personal';
const MAX_ROWS = 500;
const MAX_CHANGES = 5000;
const RETRIES = 4;
const APPLIED = 'applied';
const REQUESTED = 'requested';
const EVIDENCE_PRUNE_AT = 20;
const EVIDENCE_MAX = 100;
const EVIDENCE_UNUSED_MS = 24 * 3600e3;
const EVIDENCE_KEEP_MS = 7 * 864e5;
const EVIDENCE_QUOTA = 50 * 1024 * 1024;
const ORPHAN_MS = 10 * 60e3;
const KEEPS_EVIDENCE = new Set(['pending', 'applied']);
const RECORD_TYPES = new Set(Object.values(TYPES));
const GROUP_NAMES = {
  education: { en: 'Education', th: 'การศึกษา' },
  results: { en: 'Results', th: 'ผลการศึกษา' },
  personal: { en: 'Personal', th: 'ส่วนบุคคล' },
  sensitive: { en: 'Sensitive data', th: 'ข้อมูลอ่อนไหว' },
  registered: { en: 'Registered address', th: 'ที่อยู่ตามทะเบียนบ้าน' },
  current: { en: 'Current address', th: 'ที่อยู่ปัจจุบัน' },
  father: { en: 'Father', th: 'บิดา' },
  mother: { en: 'Mother', th: 'มารดา' },
  guardian: { en: 'Guardian', th: 'ผู้ปกครอง' },
  other: { en: 'Other', th: 'อื่นๆ' },
  registry: { en: 'Registry edit', th: 'งานทะเบียนแก้ไข' },
  import: { en: 'Import', th: 'นำเข้าไฟล์' },
};

const now = () => new Date().toISOString();
const newChangeId = () => `rc_${crypto.randomBytes(12).toString('base64url')}`;
const newCaseId = () => `wf_${crypto.randomBytes(12).toString('base64url')}`;
const digestOf = (ids) => crypto.createHash('sha256').update([...ids].sort().join('\n')).digest('base64url');
const sameLanguage = (key, name) => S.THAI.test(String(name || '')) === (key === 'name.th');
const fail = (status, code) => new HttpError(status, code);
const nameOf = (u) => (u ? String(u.name || '') : '');
const pick = (values, keys) => Object.fromEntries(keys.map((k) => [k, values[k] === undefined ? null : values[k]]));
const isConflict = (err, field) => Boolean(err) && err.code === 'SCX_CONFLICT' && err.field === field;

function invalid(fields) {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
}

function failure(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

const supported = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');

function groupTitle(group) {
  const g = GROUP_NAMES[group] || { en: group, th: group };
  return { en: `Student record: ${g.en}`, th: `ระเบียนประวัติ: ${g.th}` };
}

function fieldNames(fields, lang) {
  return fields.map((k) => {
    const f = F.BY_KEY.get(k);
    return f ? f.name[lang === 'th' ? 'th' : 'en'] : k;
  }).join(', ');
}

function changeOut(c, shown = null) {
  return {
    id: c.id,
    kind: c.kind,
    group: c.group,
    fields: shown ? c.fields.filter((k) => shown.has(k)) : [...c.fields],
    status: c.status,
    caseId: c.caseId,
    createdAt: c.createdAt,
    decidedAt: c.decidedAt || null,
    ...(awaitsEmail(c) ? { awaiting: 'email' } : {}),
  };
}

function awaitsEmail(c) {
  return c.kind === 'change' && c.status === 'pending' && !c.caseId && c.fields.includes(CONFIRMED_KEY);
}

function typeOfStudentChange(group, fields) {
  if (group === 'sensitive') return TYPES.sensitive;
  return fields.some((k) => F.BY_KEY.get(k).edit === 'D') ? TYPES.evidence : TYPES.change;
}

function withResults(current, values, resultsAsOf) {
  const changed = Object.fromEntries(Object.entries(values).filter(([k, v]) => !F.same(current.values[k], v)));
  if (resultsAsOf && resultsAsOf !== current.resultsAsOf) {
    for (const [k, v] of Object.entries(values)) if (F.BY_KEY.get(k).group === 'results') changed[k] = v;
  }
  return changed;
}

function relatedKeys(fields) {
  const out = new Set();
  for (const k of fields) {
    const f = F.BY_KEY.get(k);
    if (!f || !['district', 'subdistrict'].includes(f.type)) continue;
    const prefix = k.slice(0, k.lastIndexOf('.'));
    out.add(`${prefix}.province`);
    if (f.type === 'subdistrict') out.add(`${prefix}.district`);
  }
  return [...out];
}

function bySensitivity(values) {
  const plain = {};
  const sensitive = {};
  for (const [k, v] of Object.entries(values)) (F.isSensitiveField(k) ? sensitive : plain)[k] = v;
  return { plain, sensitive };
}

function createRecords({ db, settings, access, features = null, engine = () => null, uploads = null, mail = null, demoGuard = null, log = console }) {
  const evidence = uploads && uploads.dir ? createEvidenceStore(uploads.dir) : null;
  const store = S.createStore({ db, log });
  const { readRecord, markClosed, addHistory, logView } = store;
  const rights = createCaseRights({ db, access });
  const emailConfirm = createEmailConfirm({ mail, demoGuard });
  const quality = createQuality({ db, access, settings, store });
  const locks = new Map();
  const custom = () => customLists(settings);
  const flowOf = () => {
    const e = engine();
    return e && typeof e.ready === 'function' && e.ready() ? e : null;
  };
  const requireFlow = () => {
    const e = flowOf();
    if (!e) throw fail(409, 'approval_unavailable');
    return e;
  };
  const on = () => supported(db) && (!features || typeof features.on !== 'function' || features.on('studentRecords'));
  const audit = (entry, by) => settings.audit({ ...entry, ...(by ? { by: by.id, byName: by.name || '' } : {}) });
  const isProtected = (user) => Boolean(demoGuard) && typeof demoGuard.isProtected === 'function' && demoGuard.isProtected(user);
  const consent = createConsent({ db, evidence, store, closeCase });

  async function serial(key, fn) {
    const before = locks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chain = before.then(() => mine);
    locks.set(key, chain);
    await before;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === chain) locks.delete(key);
    }
  }

  async function closeCase(caseId) {
    const e = flowOf();
    if (!e || !caseId) return;
    if ((await db.listRecordChanges({ caseId, status: 'pending', limit: 1 })).length) return;
    const c = await db.getCase(caseId);
    if (!c || (c.status !== 'pending' && c.status !== 'returned')) return;
    await e.cancel(c.id, c.createdBy).catch((err) => log.warn(`[records] could not close the case of a closed change (${err.code || 'failed'})`));
  }

  async function studentOr404(userId) {
    const student = typeof userId === 'string' && userId.length <= 80 ? await db.findUserById(userId) : null;
    if (!student || !R.hasRecord(access, student)) throw fail(404, 'not_found');
    return student;
  }

  function studentMay(student) {
    const locked = isProtected(student);
    const confirms = emailConfirm.ready();
    return new Set(F.FIELDS.filter((f) => R.studentEditable(f) && (!locked || !NAME_KEYS.has(f.key)) && (f.key !== CONFIRMED_KEY || confirms)).map((f) => f.key));
  }

  function staffMay(staff, student) {
    const out = R.staffEditable(access, staff, student);
    if (isProtected(student)) for (const k of NAME_KEYS) out.delete(k);
    return out;
  }

  function directoryEmails(student, values) {
    const out = {};
    const provider = String(student.directoryId || '').split(':')[0];
    for (const [key, name] of [['email.google', 'google'], ['email.microsoft', 'microsoft']]) {
      if (provider === name && student.email && F.isEmpty(values[key])) out[key] = student.email;
    }
    return out;
  }

  async function derivedOf(student, values) {
    const tree = access.tree();
    const unit = student.orgUnitId ? tree.byId.get(student.orgUnitId) : null;
    const faculty = unit ? tree.facultyOf(unit.id) : null;
    const campus = unit ? tree.ancestors(unit.id).map((id) => tree.byId.get(id)).find((u) => u && u.kind === 'campus') || null : null;
    const curriculum = values.curriculumId && typeof db.getCurriculum === 'function' ? await db.getCurriculum(values.curriculumId).catch(() => null) : null;
    const advisor = student.advisorId ? await db.findUserById(student.advisorId) : null;
    const degree = curriculum && curriculum.degree && (curriculum.degree.th || curriculum.degree.en) ? { th: curriculum.degree.th || '', en: curriculum.degree.en || '' } : null;
    return {
      values: {
        studentId: student.studentId || null,
        facultyId: faculty ? faculty.id : null,
        campusId: campus ? campus.id : null,
        advisorId: advisor ? advisor.id : null,
        degree,
        ...directoryEmails(student, values),
      },
      labels: {
        facultyId: faculty ? { ...faculty.name } : null,
        campusId: campus ? { ...campus.name } : null,
        curriculumId: curriculum ? { ...(curriculum.name || {}) } : null,
        advisorId: advisor ? { en: advisor.name, th: advisor.name } : null,
      },
    };
  }

  async function curriculumProblem(values) {
    const id = values.curriculumId;
    if (F.isEmpty(id) || typeof db.getCurriculum !== 'function') return '';
    return (await db.getCurriculum(id).catch(() => null)) ? '' : 'invalid';
  }

  async function view(viewer, student) {
    if (viewer && student && viewer.id === student.id) assertOwnOpen(access, viewer);
    if (!R.hasRecord(access, student)) throw fail(404, 'not_found');
    const keys = R.visibleKeys(access, viewer, student);
    if (!keys.size) throw fail(404, 'not_found');
    const own = viewer.id === student.id;
    const rec = await readRecord(student);
    const der = await derivedOf(student, rec.values);
    const all = { ...rec.values, ...der.values };
    const results = await require('../grades/summary').resultsFor({ db, settings, features, log }, viewer, student);
    if (results) for (const k of RESULT_KEYS) all[k] = results[k];
    const resultsAsOf = results ? results.resultsAsOf : rec.resultsAsOf;
    const record = {};
    for (const key of F.KEYS) if (keys.has(key) && all[key] !== null && all[key] !== undefined) record[key] = all[key];
    const labels = {};
    for (const [k, v] of Object.entries(der.labels)) if (v && keys.has(k)) labels[k] = v;
    const editable = {};
    if (own) {
      for (const k of studentMay(student)) editable[k] = F.BY_KEY.get(k).edit;
    } else {
      for (const k of staffMay(viewer, student)) editable[k] = 'R';
    }
    const waiting = await closeExpired(student, await db.listRecordChanges({ userId: student.id, status: 'pending', limit: 100 }));
    const pending = waiting
      .map((c) => changeOut(c, own ? null : keys))
      .filter((c) => c.fields.length)
      .map(({ id, kind, group, fields, status, caseId, awaiting }) => ({ id, kind, group, fields, status, caseId, ...(awaiting ? { awaiting } : {}) }));
    await logView(viewer, student, 'record');
    return {
      student: { id: student.id, name: student.name, studentId: student.studentId },
      record,
      labels,
      editable,
      pending,
      version: rec.version,
      ...(own ? { consent: consentView(rec) } : {}),
      ...(keys.has('gpax') && resultsAsOf ? { resultsAsOf } : {}),
      ...listsView(),
    };
  }

  function listsView() {
    return {
      ...F.listsView(custom()),
      yearEra: academics.settingsOf(settings).yearEra,
      phoneCountries: phones.view(),
      defaultCountry: phones.defaultCountry(settings),
    };
  }

  async function closeExpired(student, list) {
    const out = [];
    for (const c of list) {
      if (awaitsEmail(c) && emailConfirm.expired(S.unseal(c.sealed).confirm)) await markClosed(c, 'withdrawn', student.id);
      else out.push(c);
    }
    return out;
  }

  function checkMerged(current, clean) {
    const merged = { ...current };
    for (const [k, v] of Object.entries(clean)) {
      if (v === null) delete merged[k];
      else merged[k] = v;
    }
    try {
      F.checkAddresses(merged);
    } catch (err) {
      if (err instanceof F.FieldError) throw invalid({ [err.field]: err.code });
      throw err;
    }
    return merged;
  }

  function cleaned(values, allowed) {
    try {
      return F.cleanValues(values, allowed, custom());
    } catch (err) {
      if (err instanceof F.FieldError) throw invalid({ [err.field]: err.code });
      throw err;
    }
  }

  function changeRow({ student, by, kind, group, values, rec, extra = {}, caseId = null, at = now() }) {
    const fields = Object.keys(values).sort();
    return {
      id: newChangeId(),
      userId: student.id,
      kind,
      group,
      fields,
      sealed: S.seal({ values, before: pick(rec.values, [...new Set([...fields, ...relatedKeys(fields)])]), ...extra }),
      baseVersion: rec.version,
      baseHash: S.hashOf(student.id, rec.values, fields),
      caseId,
      status: 'pending',
      createdBy: by.id,
      createdAt: at,
    };
  }

  async function createChange(given) {
    try {
      return await db.createRecordChange(changeRow(given));
    } catch (err) {
      if (isConflict(err, 'pending')) throw fail(409, 'change_pending');
      throw err;
    }
  }

  async function openCase(change, { student, by, type }) {
    const e = requireFlow();
    const caseId = change.caseId || newCaseId();
    if (!change.caseId && !(await db.updateRecordChange(change.id, { caseId }, { from: 'pending' }))) throw fail(409, 'not_pending');
    let c;
    try {
      c = await e.start({
        id: caseId,
        type,
        subjectUserId: student.id,
        createdBy: by.id,
        unitId: student.orgUnitId || access.tree().rootId,
        title: groupTitle(change.group),
        payload: { changeId: change.id, kind: change.kind, group: change.group, fields: change.fields },
        context: {},
      });
      if (c.id !== caseId) throw failure('case_id_mismatch');
    } catch (err) {
      if (!change.caseId) await db.updateRecordChange(change.id, { caseId: null }, { from: 'pending' }).catch(() => {});
      throw err;
    }
    const saved = (await db.getRecordChange(change.id)) || { ...change, caseId: c.id };
    audit({ action: 'record_change_requested', name: `${change.id} ${c.reference} ${change.group}: ${change.fields.join(', ')}` }, by);
    return saved;
  }

  async function begin({ type, ...given }) {
    requireFlow();
    const change = await createChange({ ...given, caseId: newCaseId() });
    let saved;
    try {
      saved = await openCase(change, { ...given, type });
    } catch (err) {
      await db.updateRecordChange(change.id, { status: 'withdrawn', decidedAt: now() }, { from: 'pending' }).catch(() => {});
      throw err;
    }
    await addHistory(given.student.id, given.by.id, 'requested', change.fields, change.id);
    return saved;
  }

  async function claimEvidence(owner, id) {
    if (!evidence || typeof id !== 'string' || !evidence.ID.test(id)) return null;
    const ref = evidence.find(owner, id);
    if (!ref) return null;
    const buf = await evidence.read(owner, ref);
    if (!buf) return null;
    return { ...ref, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
  }

  async function clearPending(student, kind, group) {
    for (const c of await db.listRecordChanges({ userId: student.id, status: 'pending', kind, limit: MAX_CHANGES })) {
      if (c.group !== group) continue;
      if (awaitsEmail(c) && emailConfirm.expired(S.unseal(c.sealed).confirm)) await markClosed(c, 'withdrawn', student.id);
      else if ((await settle(c)).status === 'pending') throw fail(409, 'change_pending');
    }
  }

  const caseOf = async (id) => (id && typeof db.getCase === 'function' ? db.getCase(id) : null);

  function leftOnClosedCase(c) {
    const e = flowOf();
    if (!c || c.status === 'pending' || !e || typeof e.effectOf !== 'function') return false;
    const effect = e.effectOf(c);
    return Boolean(effect) && effect.state === 'done';
  }

  async function settle(change, { at = Date.now() } = {}) {
    if (!change || change.status !== 'pending' || awaitsEmail(change) || !flowOf()) return change;
    if (change.caseId) {
      const c = await caseOf(change.caseId);
      if (c && leftOnClosedCase(c)) return markClosed(change, CLOSED_AS[c.status] || 'stale', '');
      if (c) return change;
    } else if (change.kind !== 'import') {
      const found = (await db.listCases({ owner: change.userId, status: ['pending', 'returned'], limit: MAX_CHANGES }))
        .find((c) => RECORD_TYPES.has(c.type) && c.subjectUserId === change.userId && (c.payload || {}).changeId === change.id);
      if (found) return (await db.updateRecordChange(change.id, { caseId: found.id }, { from: 'pending' })) || db.getRecordChange(change.id);
    }
    if (change.kind === 'import' && at - Date.parse(change.createdAt) < ORPHAN_MS) return change;
    return markClosed(change, 'withdrawn', '');
  }

  async function submit(user, { group, values, evidenceFileId, consent: agreed }) {
    assertOwnOpen(access, user);
    if (!R.hasRecord(access, user)) throw fail(404, 'not_found');
    if (typeof group !== 'string' || !F.CHANGE_GROUPS.includes(group) || group === 'results') throw invalid({ group: 'invalid' });
    const may = studentMay(user);
    const clean = cleaned(values, (f) => may.has(f.key) && f.changeGroup === group);
    S.requireKey();
    return serial(user.id, async () => {
      await clearPending(user, 'change', group);
      let rec = await readRecord(user);
      const changed = withResults(rec, clean, null);
      const keys = Object.keys(changed);
      if (!keys.length) throw fail(400, 'nothing_changed');
      checkMerged(rec.values, changed);
      const needsConsent = lacking(rec, changed).length > 0;
      if (needsConsent && agreed !== true) throw invalid({ consent: 'required' });
      const extra = {};
      if (keys.some((k) => F.BY_KEY.get(k).edit === 'D')) {
        const ref = await claimEvidence(user.studentId, evidenceFileId);
        if (!ref) throw invalid({ evidenceFileId: 'required' });
        extra.evidence = ref;
      }
      requireFlow();
      if (needsConsent) {
        rec = await consent.set(user, true);
        audit({ action: 'record_consent_given', name: user.studentId }, user);
      }
      const given = { student: user, by: user, kind: 'change', group, values: changed, rec, extra };
      if (changed[CONFIRMED_KEY]) {
        const link = emailConfirm.issue(user);
        const change = await createChange({ ...given, extra: { ...extra, confirm: link.sealed } });
        await addHistory(user.id, user.id, 'requested', change.fields, change.id);
        emailConfirm.send(user, change, changed[CONFIRMED_KEY], link.token);
        return { change: changeOut(change) };
      }
      return { change: changeOut(await begin({ ...given, type: typeOfStudentChange(group, keys) })) };
    });
  }

  async function confirmEmail(user, id, token) {
    const found = CHANGE_ID.test(String(id || '')) ? await db.getRecordChange(id) : null;
    if (!found || found.userId !== user.id || found.createdBy !== user.id || !R.hasRecord(access, user)) throw fail(404, 'not_found');
    assertOwnOpen(access, user);
    return serial(user.id, async () => {
      const change = await db.getRecordChange(found.id);
      if (!awaitsEmail(change)) throw fail(409, 'not_pending');
      const inner = S.unseal(change.sealed);
      if (!emailConfirm.matches(inner.confirm, token) || emailConfirm.expired(inner.confirm)) throw fail(400, 'record_confirm_invalid');
      const rec = await readRecord(user);
      if (!S.hashFits(user.id, rec.values, change.fields, change.baseHash)) {
        await markClosed(change, 'stale', user.id);
        throw fail(409, 'record_changed');
      }
      return { change: changeOut(await openCase(change, { student: user, by: user, type: typeOfStudentChange(change.group, change.fields) })) };
    });
  }

  async function setConsent(user, given) {
    assertOwnOpen(access, user);
    if (!R.hasRecord(access, user)) throw fail(404, 'not_found');
    if (typeof given !== 'boolean') throw invalid({ given: 'invalid' });
    S.requireKey();
    return serial(user.id, async () => {
      const was = hasConsent(await readRecord(user));
      const rec = await consent.set(user, given);
      if (was !== given) audit({ action: given ? 'record_consent_given' : 'record_consent_withdrawn', name: user.studentId }, user);
      return { consent: consentView(rec) };
    });
  }

  async function registry(staff, student, values) {
    if (!R.hasRecord(access, student)) throw fail(404, 'not_found');
    const allowed = staffMay(staff, student);
    if (!allowed.size) throw fail(403, 'staff_only');
    const clean = cleaned(values, (f) => allowed.has(f.key));
    S.requireKey();
    return serial(student.id, async () => {
      const rec = await readRecord(student);
      const changed = withResults(rec, clean, null);
      if (!Object.keys(changed).length) throw fail(400, 'nothing_changed');
      checkMerged(rec.values, changed);
      const badCurriculum = await curriculumProblem(changed);
      if (badCurriculum) throw invalid({ curriculumId: badCurriculum });
      const noConsent = lacking(rec, changed);
      if (noConsent.length) throw invalid(Object.fromEntries(noConsent.map((k) => [k, 'consent_required'])));
      const { plain, sensitive } = bySensitivity(changed);
      const parts = [['registry', plain, TYPES.registry], ['sensitive', sensitive, TYPES.sensitive]].filter(([, part]) => Object.keys(part).length);
      for (const [group] of parts) await clearPending(student, 'registry', group);
      const made = [];
      for (const [group, part, type] of parts) made.push(changeOut(await begin({ student, by: staff, kind: 'registry', group, type, values: part, rec })));
      return { change: made[0], changes: made };
    });
  }

  async function withdraw(user, id) {
    const found = CHANGE_ID.test(String(id || '')) ? await db.getRecordChange(id) : null;
    if (!found || found.createdBy !== user.id) throw fail(404, 'not_found');
    if (found.userId === user.id) assertOwnOpen(access, user);
    if (found.status !== 'pending') throw fail(409, 'not_pending');
    return serial(found.userId, async () => {
      const change = await settle(await db.getRecordChange(found.id));
      if (change.status !== 'pending') {
        if (change.status !== 'withdrawn') throw fail(409, 'not_pending');
        return { change: changeOut(change) };
      }
      if (!change.caseId) {
        if (!awaitsEmail(change)) throw fail(409, 'not_pending');
        return { change: changeOut(await markClosed(change, 'withdrawn', user.id)) };
      }
      await requireFlow().cancel(change.caseId, user.id);
      return { change: changeOut(await db.getRecordChange(found.id)) };
    });
  }

  async function curriculumLabel(id) {
    const c = id && typeof db.getCurriculum === 'function' ? await db.getCurriculum(id).catch(() => null) : null;
    return c && c.name ? { curriculumId: { en: c.name.en || '', th: c.name.th || '' } } : {};
  }

  async function rowOf(change, got) {
    const inner = S.unseal(change.sealed);
    const fields = change.fields.filter((k) => got.shown.has(k));
    const before = change.status !== 'pending' && inner.before ? inner.before : (await readRecord(got.student)).values;
    const shownKeys = [...new Set([...fields, ...relatedKeys(fields)])];
    const values = inner.values || {};
    const after = Object.fromEntries(shownKeys.map((k) => [k, k in values ? values[k] : before[k] === undefined ? null : before[k]]));
    const labels = fields.includes('curriculumId') ? { before: await curriculumLabel(before.curriculumId), after: await curriculumLabel(values.curriculumId) } : null;
    return {
      student: { id: got.student.id, name: got.student.name, studentId: got.student.studentId },
      change: changeOut(change, got.shown),
      before: pick(before, shownKeys),
      after,
      ...(labels ? { labels } : {}),
      ...(inner.resultsAsOf && fields.some((k) => F.BY_KEY.get(k).group === 'results') ? { resultsAsOf: inner.resultsAsOf } : {}),
      evidence: Boolean(inner.evidence),
    };
  }

  async function changeView(viewer, id, { offset = 0 } = {}) {
    const change = CHANGE_ID.test(String(id || '')) ? await db.getRecordChange(id) : null;
    if (!change) throw fail(404, 'not_found');
    const c = change.caseId && typeof db.getCase === 'function' ? await db.getCase(change.caseId) : null;
    const memo = {};
    const got = await rights.changeAccess(viewer, change, c, memo);
    if (!got) throw fail(404, 'not_found');
    const out = await rowOf(change, got);
    await logView(viewer, got.student, 'record');
    if (change.kind !== 'import' || !change.caseId || !['approver', 'creator'].includes(got.role)) return out;
    const others = (await db.listRecordChanges({ caseId: change.caseId, limit: MAX_CHANGES })).filter((x) => x.id !== change.id);
    const allowed = [];
    for (const other of others) {
      const seen = await rights.changeAccess(viewer, other, c, memo);
      if (seen && seen.role !== 'owner') allowed.push([other, seen]);
    }
    const from = Math.max(0, Math.floor(Number(offset)) || 0);
    const rows = [];
    for (const [other, seen] of allowed.slice(from, from + MAX_ROWS)) {
      rows.push(await rowOf(other, seen));
      await logView(viewer, seen.student, 'record');
    }
    return { ...out, ...(allowed.length ? { rows, rowsTotal: allowed.length } : {}) };
  }

  async function evidenceOf(viewer, id) {
    const change = CHANGE_ID.test(String(id || '')) ? await db.getRecordChange(id) : null;
    if (!change || !evidence) throw fail(404, 'not_found');
    const got = await rights.changeAccess(viewer, change);
    if (!got || !rights.mayOpenEvidence(viewer, change, got)) throw fail(404, 'not_found');
    const ref = S.unseal(change.sealed).evidence;
    const buf = ref ? await evidence.read(got.student.studentId, ref) : null;
    if (!buf) throw fail(404, 'not_found');
    await logView(viewer, got.student, 'evidence');
    return { buffer: buf, mime: evidence.mimeOf(ref.ext), name: `evidence.${ref.ext}` };
  }

  async function pruneEvidence(user, at = Date.now()) {
    const files = await evidence.list(user.studentId);
    if (!files.length) return { kept: [], unused: 0, removed: 0 };
    const keep = new Set();
    const expired = new Set();
    for (const c of await db.listRecordChanges({ userId: user.id, limit: MAX_CHANGES })) {
      const ref = S.unseal(c.sealed).evidence;
      if (!ref) continue;
      const closedAt = Date.parse(c.decidedAt || c.createdAt);
      if (KEEPS_EVIDENCE.has(c.status) || !(at - closedAt >= EVIDENCE_KEEP_MS)) keep.add(ref.id);
      else expired.add(ref.id);
    }
    const kept = [];
    let unused = 0;
    let removed = 0;
    for (const file of files) {
      if (keep.has(file.id)) {
        kept.push(file);
      } else if (expired.has(file.id) || at - file.savedAt > EVIDENCE_UNUSED_MS) {
        await evidence.remove(user.studentId, file);
        removed += 1;
      } else {
        kept.push(file);
        unused += 1;
      }
    }
    return { kept, unused, removed };
  }

  async function makeRoomForEvidence(user, incoming) {
    const { kept, unused } = await pruneEvidence(user);
    if (unused >= EVIDENCE_MAX) throw fail(409, 'record_evidence_full');
    const bytes = kept.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
    if (bytes + incoming > EVIDENCE_QUOTA) throw fail(409, 'record_evidence_quota');
  }

  async function saveEvidence(user, buffer) {
    assertOwnOpen(access, user);
    if (!R.hasRecord(access, user) || !evidence) throw fail(404, 'not_found');
    S.requireKey();
    const room = () => makeRoomForEvidence(user, Buffer.isBuffer(buffer) ? buffer.length : 0);
    const alone = (fn) => serial(user.id, fn);
    await alone(room);
    try {
      const ref = await evidence.save(user.studentId, buffer, { room, alone, turn: turnFor(uploads, user, buffer) });
      return { evidence: { id: ref.id, size: ref.size, type: ref.ext } };
    } catch (err) {
      if (err.code === 'records_key_missing') throw fail(503, 'records_key_missing');
      throw err;
    }
  }

  async function changesOf(user) {
    assertOwnOpen(access, user);
    const list = await db.listRecordChanges({ userId: user.id, limit: 200 });
    return { changes: list.map((c) => changeOut(c)) };
  }

  async function historyOf(viewer, student) {
    if (viewer && student && viewer.id === student.id) assertOwnOpen(access, viewer);
    const keys = R.visibleKeys(access, viewer, student);
    if (!R.hasRecord(access, student) || !keys.size) throw fail(404, 'not_found');
    const names = new Map();
    const out = [];
    for (const h of await db.listRecordHistory(student.id, { limit: 200 })) {
      const fields = h.fields.filter((k) => keys.has(k));
      if (!fields.length) continue;
      if (h.by && !names.has(h.by)) names.set(h.by, nameOf(await db.findUserById(h.by)));
      out.push({ at: h.at, action: h.action, fields, changeId: h.changeId, by: h.by ? { name: names.get(h.by) || '' } : null });
    }
    return { history: out };
  }

  async function viewsOf(student) {
    assertOwnOpen(access, student);
    const names = new Map();
    const out = [];
    for (const v of await db.listRecordViews(student.id, { limit: 200 })) {
      if (!names.has(v.viewerId)) names.set(v.viewerId, nameOf(await db.findUserById(v.viewerId)));
      out.push({ at: v.at, what: v.what, viewer: { name: names.get(v.viewerId) || '' } });
    }
    return { views: out };
  }

  async function applyOne(change, byId) {
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const fresh = await db.getRecordChange(change.id);
      if (!fresh || fresh.status !== 'pending') return fresh;
      const student = await db.findUserById(fresh.userId);
      if (!student) return markClosed(fresh, 'stale', byId);
      const rec = await readRecord(student);
      if (!S.hashFits(student.id, rec.values, fresh.fields, fresh.baseHash)) return markClosed(fresh, 'stale', byId);
      const inner = S.unseal(fresh.sealed);
      if (lacking(rec, inner.values || {}).length) return markClosed(fresh, 'stale', byId);
      const renames = fresh.fields.some((k) => NAME_KEYS.has(k));
      if (renames && isProtected(student)) return markClosed(fresh, 'stale', byId);
      let merged;
      try {
        merged = checkMerged(rec.values, inner.values || {});
      } catch {
        return markClosed(fresh, 'stale', byId);
      }
      const resultsAsOf = inner.resultsAsOf && fresh.fields.some((k) => F.BY_KEY.get(k).group === 'results') ? inner.resultsAsOf : rec.resultsAsOf;
      const userPatch = {};
      let follows = '';
      if (renames) {
        const account = nameOf(student);
        const own = S.THAI.test(account) ? 'name.th' : 'name.en';
        const given = (inner.values || {})[own];
        if (fresh.fields.includes(own)) {
          if (given && sameLanguage(own, given)) userPatch.name = given;
        } else if (account && sameLanguage(own, account) && merged[own] !== account) {
          merged[own] = account;
          follows = own;
        }
      }
      const shape = S.shapeOf(merged, resultsAsOf, rec.consent);
      try {
        await db.applyRecordChange({
          changeId: fresh.id, userId: fresh.userId, expectedVersion: rec.exists ? rec.version : 0, ...shape, userPatch, decidedAt: now(),
          history: { id: crypto.randomUUID(), at: now(), by: byId || '', action: APPLIED, fields: fresh.fields, changeId: fresh.id },
        });
      } catch (err) {
        if (isConflict(err, 'record')) continue;
        if (isConflict(err, 'change')) return db.getRecordChange(fresh.id);
        throw err;
      }
      if (follows) await addHistory(fresh.userId, byId, 'from_account', [follows], fresh.id);
      await staleOthers(fresh, byId);
      return db.getRecordChange(fresh.id);
    }
    throw failure('record_busy');
  }

  async function staleOthers(applied, byId) {
    const student = await db.findUserById(applied.userId);
    if (!student) return;
    const rec = await readRecord(student);
    for (const other of await db.listRecordChanges({ userId: applied.userId, status: 'pending', limit: MAX_CHANGES })) {
      if (other.id === applied.id || !other.fields.some((k) => applied.fields.includes(k))) continue;
      if (S.hashFits(student.id, rec.values, other.fields, other.baseHash)) continue;
      await markClosed(other, 'stale', byId);
      if (other.caseId !== applied.caseId) await closeCase(other.caseId);
    }
  }

  const lastActor = (c) => ([...(c.history || [])].reverse().find((h) => h && h.by && ['approve', 'reject', 'return', 'cancelled'].includes(h.action)) || {}).by || '';

  async function pendingOfCase(c) {
    const list = await db.listRecordChanges({ caseId: c.id, status: 'pending', limit: MAX_CHANGES });
    const p = c.payload || {};
    if (!list.length && p.changeId && typeof p.digest !== 'string') {
      const one = await db.getRecordChange(p.changeId);
      if (one && one.status === 'pending' && !one.caseId && (p.kind === 'import' || one.userId === c.subjectUserId)) list.push(one);
    }
    return list;
  }

  async function bound(c) {
    const p = c.payload || {};
    if (p.kind !== 'import' || typeof p.digest !== 'string') return true;
    const all = await db.listRecordChanges({ caseId: c.id, limit: MAX_CHANGES });
    return all.length === p.count && digestOf(all.map((x) => x.id)) === p.digest;
  }

  async function approversOf(c) {
    const ids = new Set();
    let last = new Set();
    for (const s of c.steps || []) {
      const here = new Set();
      for (const d of s.decisions || []) {
        if (d.action !== 'approve') continue;
        for (const id of [d.by, d.onBehalfOf].filter((x) => x !== null && x !== undefined)) {
          ids.add(id);
          here.add(id);
        }
      }
      if (here.size) last = here;
    }
    const all = [];
    for (const id of ids) all.push((id && (await db.findUserById(id))) || { id, active: false });
    return { all, last: all.filter((u) => last.has(u.id)) };
  }

  async function approvedFor(c, change, approvers) {
    const student = await db.findUserById(change.userId);
    if (!student || !approvers.last.length) return false;
    const needs = needsOf(c, change.fields);
    return approvers.all.every((u) => u.id !== change.userId && u.id !== change.createdBy)
      && approvers.last.every((u) => u.active !== false && needs.every((need) => access.can(u, need, R.targetOf(student))));
  }

  async function changedMeanwhile(change) {
    const student = await db.findUserById(change.userId);
    return !student || !S.hashFits(student.id, (await readRecord(student)).values, change.fields, change.baseHash);
  }

  async function onDecided(c) {
    const p = c.payload || {};
    const list = await pendingOfCase(c);
    const by = lastActor(c);
    if (c.status === 'approved') {
      if (!c.steps.some((s) => s.decisions.some((d) => d.action === 'approve'))) throw failure('no_approval');
      if (!(await bound(c))) {
        for (const change of list) await markClosed(change, 'stale', by);
        settings.audit({ action: 'record_import_mismatch', name: `${c.reference}: ${list.length}`, by, byName: '' });
        return;
      }
      const approvers = await approversOf(c);
      let applied = 0;
      let stale = 0;
      let refused = 0;
      for (const change of list) {
        if (!(await approvedFor(c, change, approvers))) {
          const moved = await changedMeanwhile(change);
          await markClosed(change, moved ? 'stale' : 'rejected', by);
          if (moved) stale += 1;
          else refused += 1;
          continue;
        }
        const done = await applyOne(change, by);
        if (done && done.status === 'applied') applied += 1;
        else stale += 1;
      }
      if (list.length) settings.audit({ action: 'record_change_applied', name: `${c.reference} ${p.changeId || ''}: applied ${applied}${stale ? `, changed meanwhile ${stale}` : ''}${refused ? `, refused ${refused}` : ''}`, by, byName: '' });
      return;
    }
    const status = CLOSED_AS[c.status];
    if (!status) return;
    for (const change of list) await markClosed(change, status, by);
  }

  async function guard(c, { action, user, onBehalfOf }) {
    const list = await pendingOfCase(c);
    if (action === 'cancel') {
      if (user.id !== c.createdBy) throw fail(403, 'not_owner');
      if (user.id === c.subjectUserId && (c.payload || {}).kind !== 'import') assertOwnOpen(access, user);
      if (list.length && c.steps.some((s) => s.decisions.length)) throw fail(409, 'already_decided');
      return;
    }
    if (!(await bound(c))) throw fail(409, 'record_import_mismatch');
    const holder = onBehalfOf ? await db.findUserById(onBehalfOf) : user;
    if (!holder || holder.active === false || user.active === false) throw fail(403, 'not_your_step');
    if (!list.length) {
      if (action === 'approve') throw fail(409, 'change_closed');
      if (!(await rights.eligible(c, user)) || !(await rights.eligible(c, holder))) throw fail(403, 'not_your_step');
      return;
    }
    const students = new Map();
    for (const change of list) {
      if (holder.id === change.userId || holder.id === change.createdBy || user.id === change.userId || user.id === change.createdBy) throw fail(403, 'own_change');
      const student = await db.findUserById(change.userId);
      const needs = needsOf(c, change.fields);
      if (!student || !needs.every((need) => access.can(user, need, R.targetOf(student)) && access.can(holder, need, R.targetOf(student)))) throw fail(403, 'not_your_step');
      students.set(change.id, student);
    }
    if (action !== 'approve') return;
    for (const change of list) {
      if (change.kind === 'import') continue;
      const student = students.get(change.id);
      if (!S.hashFits(student.id, (await readRecord(student)).values, change.fields, change.baseHash)) throw fail(409, 'record_changed');
    }
  }

  async function importBatch(user, items) {
    S.requireKey();
    requireFlow();
    const parts = { plain: [], sensitive: [] };
    const people = new Set();
    for (const { student, values, resultsAsOf } of items) {
      const rec = await readRecord(student);
      const split = bySensitivity(withResults(rec, values, resultsAsOf));
      for (const part of ['plain', 'sensitive']) {
        if (!Object.keys(split[part]).length) continue;
        parts[part].push({ student, rec, changed: split[part], resultsAsOf });
        people.add(student.id);
      }
    }
    const cases = [];
    for (const [part, type] of [['plain', TYPES.import], ['sensitive', TYPES.sensitive]]) {
      const made = parts[part].length ? await importCase(user, parts[part], type) : null;
      if (made) cases.push(made);
    }
    return { pending: people.size, caseId: cases.length ? cases[0].caseId : null, ...(cases.length ? { reference: cases[0].reference, cases } : {}) };
  }

  function commonUnit(students) {
    const tree = access.tree();
    let common = null;
    for (const student of students) {
      const chain = tree.ancestors(student.orgUnitId && tree.byId.has(student.orgUnitId) ? student.orgUnitId : tree.rootId);
      common = common ? common.filter((id) => chain.includes(id)) : chain;
    }
    return (common && common[0]) || tree.rootId;
  }

  async function currentUnit(c) {
    if ((c.payload || {}).kind !== 'import') return subjectUnit(c, { db });
    const wanted = [...new Set((await pendingOfCase(c)).map((x) => x.userId))];
    if (!wanted.length) return null;
    const students = await usersByIds(wanted);
    return students.length ? commonUnit(students) : null;
  }

  async function usersByIds(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += MAX_ROWS) {
      const part = ids.slice(i, i + MAX_ROWS);
      const want = new Set(part);
      const found = (await db.listUsers({ ids: part, limit: part.length })).filter((u) => want.has(u.id));
      const seen = new Set(found.map((u) => u.id));
      for (const id of part) {
        if (seen.has(id)) continue;
        const u = await db.findUserById(id);
        if (u) found.push(u);
      }
      out.push(...found);
    }
    return out;
  }

  async function insertRows(changes, history) {
    if (typeof db.createRecordChanges === 'function') return db.createRecordChanges(changes, history);
    const out = [];
    for (const ch of changes) out.push(await db.createRecordChange(ch));
    for (const h of history) await addHistory(h.userId, h.by, h.action, h.fields, h.changeId);
    return out;
  }

  async function keepConsent(changes, rows) {
    const students = new Map(rows.map((r) => [r.student.id, r.student]));
    const strip = (values) => Object.fromEntries(Object.entries(values || {}).filter(([k]) => !F.CONSENT_KEYS.includes(k)));
    for (const ch of changes) {
      if (!ch.fields.some((k) => F.CONSENT_KEYS.includes(k))) continue;
      await serial(ch.userId, async () => {
        const fresh = await db.getRecordChange(ch.id);
        if (!fresh) return;
        const inner = S.unseal(fresh.sealed);
        const rec = await readRecord(students.get(ch.userId));
        if (fresh.status === 'pending' && !lacking(rec, inner.values || {}).length) return;
        if (fresh.status === 'pending') await markClosed(fresh, 'withdrawn', '');
        await db.updateRecordChange(fresh.id, { sealed: S.seal({ ...inner, values: strip(inner.values), ...(inner.before ? { before: strip(inner.before) } : {}) }) });
      });
    }
  }

  async function importCase(user, rows, type) {
    const e = requireFlow();
    const caseId = newCaseId();
    const unitId = commonUnit(rows.map((r) => r.student));
    const fields = [...new Set(rows.flatMap((r) => Object.keys(r.changed)))].sort();
    const at = now();
    const changes = rows.map(({ student, rec, changed, resultsAsOf }) => {
      const extra = resultsAsOf && Object.keys(changed).some((k) => F.BY_KEY.get(k).group === 'results') ? { resultsAsOf } : {};
      return changeRow({ student, by: user, kind: 'import', group: 'import', values: changed, rec, extra, caseId, at });
    });
    const history = changes.map((ch) => ({ id: crypto.randomUUID(), userId: ch.userId, at, by: user.id, action: REQUESTED, fields: ch.fields, changeId: ch.id }));
    await insertRows(changes, history);
    let c;
    try {
      await keepConsent(changes, rows);
      if (!(await db.listRecordChanges({ caseId, status: 'pending', limit: 1 })).length) return null;
      c = await e.start({
        id: caseId, type, subjectUserId: user.id, createdBy: user.id, unitId, title: groupTitle('import'),
        payload: { changeId: changes[0].id, kind: 'import', group: 'import', count: changes.length, digest: digestOf(changes.map((ch) => ch.id)), fields: fields.slice(0, 80) }, context: {},
      });
      if (c.id !== caseId) throw failure('case_id_mismatch');
    } catch (err) {
      for (const ch of changes) await markClosed(ch, 'withdrawn', user.id).catch(() => {});
      throw err;
    }
    audit({ action: 'record_import_requested', name: `${c.reference}: ${changes.length} record(s)` }, user);
    return { caseId: c.id, reference: c.reference, type, pending: changes.length };
  }

  async function sweep({ now: at = Date.now() } = {}) {
    const out = { closed: 0, evidence: 0 };
    if (!on() || !flowOf()) return out;
    for (const c of await db.listRecordChanges({ status: 'pending', limit: MAX_CHANGES })) {
      if (awaitsEmail(c)) continue;
      const done = c.kind === 'import' ? await settle(c, { at }) : await serial(c.userId, async () => settle(await db.getRecordChange(c.id), { at }));
      if (done && done.status !== 'pending') out.closed += 1;
    }
    if (!evidence) return out;
    const owners = new Set();
    for (const c of await db.listRecordChanges({ status: ['withdrawn', 'rejected', 'stale', 'returned'], limit: MAX_CHANGES })) {
      if (at - Date.parse(c.decidedAt || c.createdAt) >= EVIDENCE_KEEP_MS) owners.add(c.userId);
    }
    for (const id of owners) {
      const u = await db.findUserById(id);
      if (u && u.studentId) out.evidence += (await serial(u.id, () => pruneEvidence(u, at))).removed;
    }
    return out;
  }

  function hiddenFrom(c, user) {
    return Boolean(user) && (user.id === c.subjectUserId || user.id === c.createdBy) && typeof access.isHeld === 'function' && access.isHeld(user);
  }

  async function exportValues(viewer, student, { terms = null } = {}) {
    const keys = R.visibleKeys(access, viewer, student);
    if (!keys.size) return null;
    const rec = await readRecord(student);
    const values = { ...rec.values };
    const results = RESULT_KEYS.some((k) => keys.has(k)) ? await require('../grades/summary').resultsFor({ db, settings, features, log }, viewer, student, { terms }) : null;
    if (results) for (const k of RESULT_KEYS) values[k] = results[k];
    return { values: Object.fromEntries([...keys].filter((k) => !F.isEmpty(values[k])).map((k) => [k, values[k]])), keys, resultsAsOf: results ? results.resultsAsOf : rec.resultsAsOf };
  }

  async function educationOf(student) {
    const rec = await readRecord(student);
    const der = await derivedOf(student, rec.values);
    return { values: { ...rec.values, ...der.values }, labels: der.labels, lists: custom() };
  }

  return {
    on, supported: () => supported(db), view, submit, confirmEmail, setConsent, registry, withdraw, changeView, evidenceOf, saveEvidence, changesOf, historyOf, viewsOf,
    onDecided, guard, eligible: rights.eligible, currentUnit, sweep, hiddenFrom, quality: quality.report, importBatch, exportValues, educationOf, listsView, staffMay, curriculumProblem,
    readRecord, shapeOf: S.shapeOf, seal: S.seal, unseal: S.unseal, studentOr404, initialValues: S.initialValues,
  };
}

function describe(c, lang) {
  const p = c.payload || {};
  const fields = Array.isArray(p.fields) ? p.fields.filter((k) => typeof k === 'string') : [];
  const g = GROUP_NAMES[p.group] || { en: String(p.group || ''), th: String(p.group || '') };
  return [
    { label: { en: 'Change', th: 'คำขอ' }, value: String(p.changeId || '') },
    { label: { en: 'Part of the record', th: 'ส่วนของระเบียน' }, value: lang === 'th' ? g.th : g.en },
    ...(p.count ? [{ label: { en: 'Records', th: 'จำนวนระเบียน' }, value: String(p.count) }] : []),
    { label: { en: 'Fields', th: 'ช่องที่ขอแก้' }, value: fieldNames(fields, lang) },
  ];
}

function href(c, user) {
  const p = c.payload || {};
  const change = encodeURIComponent(String(p.changeId || ''));
  if (p.kind !== 'import' && user.id === c.subjectUserId) return '/record';
  if (p.kind === 'import') return `/record?change=${change}`;
  return `/record?student=${encodeURIComponent(c.subjectUserId)}&change=${change}`;
}

module.exports = { createRecords, supported, describe, href, TYPES, GROUP_NAMES, DB_METHODS, CHANGE_ID };
