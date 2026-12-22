'use strict';

const { HttpError, str } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { clientIp } = require('../lib/security');
const { downloadHeaders } = require('../lib/uploads');
const docgen = require('../lib/docgen');
const T = require('../lib/docgen/templates');
const languages = require('../lib/languages');
const { facultyNames } = require('../lib/org');
const { pageSvg } = require('../lib/docgen/svg');
const { ANY, rejectUnknown } = require('../lib/admin-guard');
const approvals = require('../lib/approvals');
const { needsApproval } = require('../lib/approvals/certificates');
require('../lib/grades/transcript');
require('../lib/competency/docgen');
require('../lib/registration/docgen');

const FEATURE = { feature: 'docgen' };
const MAX_PREVIEW_PAGES = 3;
const DOC_ID = /^doc_[A-Za-z0-9_-]{8,40}$/;
const HOST = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i;
const OLD_DEFAULTS = {
  registrar: ['requests.own', 'staff.requests', 'staff.content'],
  staff: ['requests.own', 'staff.requests', 'staff.content', 'site.edit', 'faculty.site'],
};

const ACADEMIC = new Set(['academics.manage', 'academics.view']);

async function addIssueRight(db, access, settings) {
  if (typeof db.listRoles !== 'function' || typeof db.updateRole !== 'function') return;
  const overrides = settings && typeof settings.getOverrides === 'function' ? settings.getOverrides() : null;
  if (overrides && overrides.docgenSetup && overrides.docgenSetup.roles === true) return;
  let changed = false;
  for (const role of await db.listRoles()) {
    const old = OLD_DEFAULTS[role.id];
    const have = Array.isArray(role.permissions) ? role.permissions : [];
    const base = have.filter((p) => !ACADEMIC.has(p));
    if (!old || base.length !== old.length || !old.every((p) => base.includes(p))) continue;
    await db.updateRole(role.id, { permissions: [...have, 'docgen.issue'] });
    changed = true;
  }
  if (overrides) settings.saveOverrides({ ...settings.getOverrides(), docgenSetup: { roles: true } });
  if (changed) await access.reload(db);
}

function register(route, ctx) {
  const { db, auth, settings, access, config } = ctx;
  const server = (config && config.app && config.app.server) || {};
  const engine = docgen.bind(docgen.createDocgen({ db, access, settings, branding: (config && config.branding) || {}, features: ctx.features }));
  ctx.docgen = engine;
  const proof = createProof({ db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  if (db && access) addIssueRight(db, access, settings).catch((err) => console.warn(`[docgen] could not add the issue right to the built-in roles: ${err.message}`));

  const who = (user, req) => ({ by: user.id, byName: user.name, ip: clientIp(req, Boolean(server.trustProxy)) });
  const lang = (v) => (languages.known(v) ? v : '');

  function originOf(req) {
    const publicUrl = ((settings.get().site || {}).publicUrl || '').replace(/\/+$/, '');
    if (publicUrl) return publicUrl;
    const proto = (server.trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()) || (server.secureCookies ? 'https' : 'http');
    const host = (server.trustProxy && String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()) || String(req.headers.host || '');
    return HOST.test(host) && (proto === 'http' || proto === 'https') ? `${proto}://${host}` : '';
  }

  const manager = (user) => {
    if (!access.can(user, 'docgen.manage')) throw new HttpError(403, 'admin_only');
  };
  const issuer = (user) => {
    if (!access.can(user, 'docgen.issue')) throw new HttpError(403, 'staff_only');
  };
  const inScope = (user, subject) => Boolean(subject) && access.can(user, 'docgen.issue', { orgUnitId: subject.orgUnitId || '' });
  const docScope = (user, record) => access.can(user, 'docgen.issue', { orgUnitId: record.unitId || '' });
  const gradesDoc = (record) => engine.usesFeature(record.templateKey, 'grades', record);

  const docHidden = (user, record) => engine.hiddenFrom(record, user);

  async function shown(user, list) {
    const out = [];
    for (const d of list) if (docScope(user, d) && !(await docHidden(user, d))) out.push(d);
    return out;
  }

  function summary(t) {
    return {
      key: t.key, name: t.name, kind: t.kind, approval: needsApproval(t) ? 'registrar' : 'none', builtIn: t.builtIn, custom: t.custom, updatedAt: t.updatedAt || null, updatedBy: t.updatedBy || '',
      langs: T.LANGS.filter((l) => Array.isArray(t.body[l]) && t.body[l].length),
      fields: t.fields,
    };
  }

  async function view(record, user) {
    const subject = await db.findUserById(record.subjectUserId);
    const by = record.issuedBy ? await db.findUserById(record.issuedBy) : null;
    const staff = docScope(user, record);
    return {
      id: record.id,
      code: record.code,
      templateKey: record.templateKey,
      title: record.title,
      lang: record.lang,
      issuedAt: record.issuedAt,
      fingerprint: record.fingerprint,
      revokedAt: record.revokedAt || null,
      subject: subject ? { id: subject.id, name: subject.name, studentId: subject.studentId } : { id: record.subjectUserId, name: '', studentId: '' },
      ...(staff ? { issuedBy: by ? by.name : '', revokeReason: record.revokeReason || null, source: record.source || '', canRevoke: !record.revokedAt } : {}),
    };
  }

  function sendPdf(res, pdf, name, inline) {
    res.writeHead(200, downloadHeaders({ mime: 'application/pdf', size: pdf.length, name, inline }));
    res.end(pdf);
  }

  route('GET', '/api/admin/docgen/templates', async ({ user }) => {
    manager(user);
    const list = await engine.listTemplates();
    return {
      templates: list.map(summary),
      placeholders: T.BUILT_IN_PLACEHOLDERS,
      sources: engine.sources(),
      blockTypes: T.BLOCK_TYPES,
      kinds: T.KINDS,
      fieldTypes: T.FIELD_TYPES,
      langs: engine.enabledLangs(),
      limits: { blocks: T.MAX_BLOCKS, fields: T.MAX_FIELDS },
    };
  }, FEATURE);

  route('GET', '/api/admin/docgen/templates/:key', async ({ user, params }) => {
    manager(user);
    const t = await engine.getTemplate(str(params.key, 60));
    if (!t) throw new HttpError(404, 'not_found');
    return { template: t };
  }, FEATURE);

  route('POST', '/api/admin/docgen/templates/:key', async ({ req, user, params, body }) => {
    manager(user);
    const key = str(params.key, 60);
    if (!T.KEY.test(key)) throw new HttpError(404, 'not_found');
    rejectUnknown(body, { template: ANY }, { code: 'invalid_fields' });
    const before = await engine.getTemplate(key);
    engine.checkTemplate(key, body.template);
    await proof.prove(req, user, body);
    const saved = await engine.saveTemplate(key, body.template, user);
    settings.audit({ action: 'doc_template_changed', name: `${key}${before ? '' : ' (new)'}`, ...who(user, req) });
    return { template: saved };
  }, FEATURE);

  route('POST', '/api/admin/docgen/templates/:key/preview', async ({ req, res, user, params, body }) => {
    manager(user);
    const key = str(params.key, 60);
    if (!T.KEY.test(key)) throw new HttpError(404, 'not_found');
    rejectUnknown(body, { template: ANY, lang: ANY, format: ANY }, { code: 'invalid_fields' });
    const template = body.template !== undefined ? engine.checkTemplate(key, body.template) : await engine.getTemplate(key);
    if (!template) throw new HttpError(404, 'not_found');
    const made = await engine.previewRender(template, lang(body.lang), originOf(req));
    if (body.format === 'svg') return { pages: made.layout.pages.length, svg: made.layout.pages.slice(0, MAX_PREVIEW_PAGES).map((_, i) => pageSvg(made.layout, i, made.fonts)) };
    sendPdf(res, made.pdf, `${key}-preview.pdf`, true);
  }, FEATURE);

  route('GET', '/api/docgen/templates', async ({ user }) => {
    issuer(user);
    return { templates: (await engine.listTemplates({ issuable: true })).map(summary), langs: engine.enabledLangs() };
  }, FEATURE);

  route('GET', '/api/docgen/students', async ({ user, query }) => {
    issuer(user);
    const q = str(query.get('q'), 80).trim();
    if (q.length < 2) return { students: [] };
    const found = await db.listUsers({ q, active: true, limit: 200 });
    const tree = access.tree();
    const students = found.filter((u) => access.is.student(u) && inScope(user, u)).slice(0, 20)
      .map((u) => ({ id: u.id, name: u.name, studentId: u.studentId, faculty: u.faculty || '', facultyName: facultyNames(u, tree) }));
    return { students };
  }, FEATURE);

  route('POST', '/api/docgen/issue', async ({ req, res, user, body }) => {
    issuer(user);
    rejectUnknown(body, { templateKey: ANY, subjectUserId: ANY, lang: ANY, fields: ANY }, { code: 'invalid_fields' });
    const subjectUserId = str(body.subjectUserId, 80);
    const subject = subjectUserId ? await db.findUserById(subjectUserId) : null;
    if (!subject || !inScope(user, subject)) throw new HttpError(404, 'not_found');
    if (subject.id === user.id) throw new HttpError(403, 'own_request');
    const template = await engine.getTemplate(str(body.templateKey, 60));
    if (!template || T.UNISSUED_ONLY.has(template.key) || T.SYSTEM_ONLY.has(template.key)) throw new HttpError(404, 'not_found');
    await proof.prove(req, user, body);
    if (needsApproval(template)) {
      await engine.checkSources({ template, subject, lang: lang(body.lang), fields: body.fields, viewer: user });
      const c = await approvals.attach(ctx).certificates.request({ template, subject, lang: lang(body.lang), fields: body.fields, by: user, origin: originOf(req) });
      settings.audit({ action: 'certificate_requested', name: `${template.key} · ${c.reference}`, ...who(user, req) });
      res.statusCode = 202;
      return { pending: { caseId: c.id, reference: c.reference } };
    }
    const made = await engine.issue({
      templateKey: template.key, subjectUserId: subject.id, lang: lang(body.lang), fields: body.fields, issuedBy: user, source: 'staff', origin: originOf(req),
    });
    settings.audit({ action: 'document_issued', name: `${template.key} · ${subject.studentId} · ${made.document.code}`, ...who(user, req) });
    res.statusCode = 201;
    return { document: await view(made.document, user) };
  }, FEATURE);

  route('GET', '/api/docgen/documents', async ({ user, query }) => {
    const subjectUserId = str(query.get('subjectUserId'), 80);
    const limit = Math.min(100, Math.max(1, Number(query.get('limit')) || 50));
    const offset = Math.min(1000000, Math.max(0, Number.parseInt(query.get('offset'), 10) || 0));
    let list;
    if (!subjectUserId || subjectUserId === user.id) {
      if (subjectUserId || !access.can(user, 'docgen.issue')) {
        list = (await db.listIssuedDocuments({ subjectUserId: user.id, limit, offset })).filter((d) => !d.revokedAt || d.subjectUserId === user.id);
        const own = [];
        for (const d of list) if (!(await docHidden(user, d))) own.push(d);
        return { documents: await Promise.all(own.map((d) => view(d, user))), mine: true };
      }
      const units = access.scopeUnits(user, 'docgen.issue');
      list = await db.listIssuedDocuments({ ...(units ? { unitIds: units } : {}), limit, offset });
    } else {
      issuer(user);
      const subject = await db.findUserById(subjectUserId);
      if (!subject || !inScope(user, subject)) throw new HttpError(404, 'not_found');
      list = await db.listIssuedDocuments({ subjectUserId, limit, offset });
    }
    return { documents: await Promise.all((await shown(user, list)).map((d) => view(d, user))), mine: false };
  }, FEATURE);

  async function readable(user, id) {
    if (!DOC_ID.test(id || '')) throw new HttpError(404, 'not_found');
    const record = await db.getIssuedDocument(id);
    if (!record) throw new HttpError(404, 'not_found');
    const own = record.subjectUserId === user.id;
    if (!(own && !record.revokedAt) && !docScope(user, record)) throw new HttpError(404, 'not_found');
    if (await docHidden(user, record)) throw new HttpError(404, 'not_found');
    return record;
  }

  route('GET', '/api/docgen/documents/:id/pdf', async ({ req, res, user, params, query }) => {
    const record = await readable(user, params.id);
    const pdf = await engine.pdfOf(record);
    if (await gradesDoc(record) && approvals.attach(ctx).grades.on()) await db.addGradeView({ studentId: record.subjectUserId, viewerId: user.id, what: 'transcript' });
    if (record.subjectUserId !== user.id) settings.audit({ action: 'document_opened', name: `${record.templateKey} · ${record.code}`, ...who(user, req) });
    sendPdf(res, pdf, `${record.templateKey}-${record.code}.pdf`, query.get('inline') === '1');
  }, { ...FEATURE, download: true });

  route('POST', '/api/docgen/documents/:id/revoke', async ({ req, user, params, body }) => {
    issuer(user);
    const id = str(params.id, 60);
    if (!DOC_ID.test(id)) throw new HttpError(404, 'not_found');
    const record = await db.getIssuedDocument(id);
    if (!record || !docScope(user, record) || await docHidden(user, record)) throw new HttpError(404, 'not_found');
    if (record.subjectUserId === user.id) throw new HttpError(403, 'own_request');
    if (record.revokedAt) throw new HttpError(409, 'already_revoked');
    if (T.SYSTEM_ONLY.has(record.templateKey)) throw new HttpError(409, 'system_document');
    rejectUnknown(body, { reason: ANY }, { code: 'invalid_fields' });
    const reason = T.cleanText(typeof body.reason === 'string' ? body.reason : '', 500).trim();
    if (!reason) {
      const err = new HttpError(400, 'invalid_fields');
      err.fields = { reason: 'required' };
      throw err;
    }
    await proof.prove(req, user, body);
    const done = await engine.revoke(record, user, reason);
    settings.audit({ action: 'document_revoked', name: `${record.templateKey} · ${record.code}`, ...who(user, req) });
    return { document: await view(done, user) };
  }, FEATURE);
}

module.exports = { register, addIssueRight };
