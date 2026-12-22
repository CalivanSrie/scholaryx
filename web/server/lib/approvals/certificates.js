'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { sealText, openText } = require('../vault');
const { mayRead } = require('../grades/transcript');

const TYPE = 'docgen.certificate';
const LANG = /^[a-z]{2,3}$/;
const ORIGIN = /^https?:\/\/[a-z0-9.-]{1,253}(:\d{1,5})?$/i;

const STEPS = [
  {
    id: 'registrar',
    name: { en: 'Registrar', th: 'งานทะเบียน' },
    approvers: [{ kind: 'role', roleId: 'registrar', scope: 'case' }],
    mode: 'any',
    parallel: false,
    slaHours: 48,
    escalateTo: null,
    requireProof: true,
  },
];

const needsApproval = (template) => Boolean(template) && template.approval !== 'none';
const documentIdOf = (caseId) => `doc_${crypto.createHash('sha256').update(String(caseId)).digest('base64url').slice(0, 24)}`;

function openFields(payload) {
  try {
    const v = JSON.parse(openText('files', String((payload && payload.fields) || '')));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function createCertificateFlow({ db, settings, access = null, features = null, engine = () => null, docgen = () => null }) {
  const flowOf = () => {
    const e = engine();
    return e && typeof e.ready === 'function' && e.ready() ? e : null;
  };
  const on = () => Boolean(flowOf()) && (!features || typeof features.on !== 'function' || features.on('docgen'));

  async function request({ template, subject, lang = '', fields, by, origin = '' }) {
    const e = flowOf();
    if (!e || !on()) throw new HttpError(409, 'approval_unavailable');
    const maker = docgen();
    if (!maker) throw new HttpError(409, 'approval_unavailable');
    maker.checkFields(template, fields);
    const given = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {};
    const kept = {};
    for (const f of template.fields || []) {
      const v = given[f.key];
      if (typeof v === 'string' || typeof v === 'number') kept[f.key] = String(v).slice(0, 300);
    }
    return e.start({
      type: TYPE,
      subjectUserId: subject.id,
      createdBy: by.id,
      unitId: subject.orgUnitId || null,
      title: { en: String((template.name || {}).en || ''), th: String((template.name || {}).th || '') },
      payload: {
        templateKey: template.key,
        lang: LANG.test(lang) ? lang : '',
        origin: ORIGIN.test(origin) ? origin : '',
        fields: sealText('files', JSON.stringify(kept)),
      },
      context: {},
    });
  }

  async function guard(c, { action, user = null, onBehalfOf = null }) {
    if (action !== 'approve') return;
    const maker = docgen();
    if (!maker || !(await maker.usesFeature(String((c.payload || {}).templateKey || ''), 'grades'))) return;
    const subject = await db.findUserById(c.subjectUserId);
    for (const id of [user && user.id, onBehalfOf].filter(Boolean)) {
      const who = await db.findUserById(id);
      if (!mayRead(access, who, subject)) throw new HttpError(403, 'docgen_grades_hidden');
    }
  }

  async function onDecided(c) {
    if (c.status !== 'approved') return;
    if (!c.steps.some((s) => s.decisions.some((d) => d.action === 'approve'))) {
      const err = new Error('no_approval');
      err.code = 'no_approval';
      throw err;
    }
    const id = documentIdOf(c.id);
    if (await db.getIssuedDocument(id)) return;
    const maker = docgen();
    if (!maker) {
      const err = new Error('docgen_not_ready');
      err.code = 'docgen_not_ready';
      throw err;
    }
    const p = c.payload || {};
    const last = [...c.history].reverse().find((h) => h && h.action === 'approve' && h.by) || {};
    const made = await maker.issue({
      id, templateKey: p.templateKey, subjectUserId: c.subjectUserId, lang: p.lang, fields: openFields(p), issuedBy: { id: c.createdBy }, readBy: last.by ? { id: last.by } : null, source: 'approved', origin: p.origin,
    });
    if (made && !made.existing) {
      settings.audit({ action: 'document_issued', name: `${p.templateKey} · ${c.reference} · ${made.document.code}`, by: last.by || '', byName: last.byName || '' });
    }
  }

  return { on, request, guard, onDecided };
}

function describe(c) {
  const p = c.payload || {};
  const rows = [
    { label: { en: 'Template', th: 'แม่แบบ' }, value: String(p.templateKey || '') },
    ...(p.lang ? [{ label: { en: 'Language', th: 'ภาษา' }, value: p.lang }] : []),
  ];
  for (const [k, v] of Object.entries(openFields(p))) rows.push({ label: { en: k, th: k }, value: String(v) });
  return rows;
}

async function keepEarlierTemplates(db, settings = null) {
  if (!db || typeof db.listDocTemplates !== 'function' || typeof db.saveDocTemplate !== 'function') return 0;
  let kept = 0;
  for (const t of await db.listDocTemplates()) {
    if (!t || !t.key || Object.prototype.hasOwnProperty.call(t, 'approval')) continue;
    await db.saveDocTemplate({ ...t, approval: 'none' });
    kept += 1;
  }
  if (kept && settings && typeof settings.audit === 'function') settings.audit({ action: 'doc_templates_kept_issuing_at_once', name: String(kept) });
  return kept;
}

const href = (c, user) => (user.id === c.subjectUserId ? '/profile' : '/certificates');

module.exports = { TYPE, STEPS, needsApproval, documentIdOf, createCertificateFlow, describe, href, keepEarlierTemplates };
