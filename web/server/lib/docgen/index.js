'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { sealText, openText } = require('../vault');
const { parseFont } = require('./ttf');
const { layoutDocument, markDemo, LayoutError } = require('./layout');
const { writePdf } = require('./pdf');
const { readImage } = require('./image');
const T = require('./templates');
const languages = require('../languages');
const appEvents = require('../events');
const AR = require('../academics/rules');
const { facultyNames } = require('../org');

const FONT_DIR = path.join(__dirname, '..', '..', 'assets', 'fonts');
const PUBLIC_DIR = path.join(__dirname, '..', '..', '..', 'public');
const QR_FILE = path.join(PUBLIC_DIR, 'js', 'core', 'qr-matrix.js');
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE = /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/;
const SOURCE_NAME = /^[a-z][a-z0-9_]{1,30}(\.[a-z][a-z0-9_]{0,30}){1,3}$/;
const RESERVED = ['subject', 'issue', 'field', 'institution'];
const LANGS = languages.codes();
const SAMPLE_CODE = 'XXXX-XXXX-XXXX';

const SOURCES = new Map();
const READERS = new Map();

function registerReader(feature, mayRead) {
  if (typeof feature !== 'string' || !feature || typeof mayRead !== 'function') throw new Error('docgen: a reader needs a feature and mayRead(access, viewer, subject)');
  READERS.set(feature, mayRead);
}

function registerSource(name, def = {}) {
  if (typeof name !== 'string' || !SOURCE_NAME.test(name) || RESERVED.includes(name.split('.')[0])) throw new Error(`docgen: bad source name "${name}"`);
  if (SOURCES.has(name)) throw new Error(`docgen: source "${name}" is already registered`);
  if (!def || typeof def.resolve !== 'function') throw new Error(`docgen: source "${name}" needs resolve(subject, ctx)`);
  SOURCES.set(name, {
    name,
    feature: def.feature || 'docgen',
    kind: def.kind === 'table' ? 'table' : 'text',
    describe: { en: String((def.describe || {}).en || name), th: String((def.describe || {}).th || (def.describe || {}).en || name) },
    resolve: def.resolve,
  });
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  return JSON.stringify(value === undefined ? null : value);
}

const fingerprintOf = (snapshot) => crypto.createHash('sha256').update(stable(snapshot)).digest('hex');

function newCode() {
  const bytes = crypto.randomBytes(12);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b & 31]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

function normalizeCode(input) {
  const raw = String(input || '').toUpperCase().replace(/[\s-]/g, '');
  if (raw.length !== 12) return '';
  const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
  return CODE.test(code) ? code : '';
}

let fontCache = null;
function loadFonts() {
  if (!fontCache) {
    fontCache = {
      regular: parseFont(fs.readFileSync(path.join(FONT_DIR, 'Sarabun-Regular.ttf'))),
      bold: parseFont(fs.readFileSync(path.join(FONT_DIR, 'Sarabun-Bold.ttf'))),
    };
  }
  return fontCache;
}

let qrModule = null;
async function qrMatrix(text) {
  if (!qrModule) qrModule = import(`data:text/javascript;base64,${fs.readFileSync(QR_FILE).toString('base64')}`);
  return (await qrModule).qrMatrix(text);
}

function formatDate(iso, lang, timeZone = current && current.timeZone ? current.timeZone() : AR.settingsOf(null).timezone) {
  try {
    return languages.formatDate(iso, { lang, timeZone });
  } catch {
    return languages.formatDate(iso, { lang, timeZone: 'UTC' });
  }
}

const pick = (value, lang) => languages.pick(value, lang);

function fail(status, code, extra = {}) {
  const err = new HttpError(status, code);
  Object.assign(err, extra);
  return err;
}

function createDocgen({ db, access, settings, branding = {}, features = null, now = () => Date.now() }) {
  const featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key) !== false;
  const conf = () => (settings && typeof settings.get === 'function' ? settings.get() : {});
  const demoSite = Boolean(settings && settings.siteMode === 'demo');

  const enabledLangs = () => languages.enabled(settings);
  const defaultLang = () => languages.defaultLang(settings);
  const timeZone = () => AR.settingsOf(settings).timezone;

  const liveSources = () => [...SOURCES.values()].filter((s) => featureOn(s.feature));
  const textSources = () => liveSources().filter((s) => s.kind === 'text').map((s) => s.name);
  const tableSources = () => liveSources().filter((s) => s.kind === 'table').map((s) => s.name);

  const builtIn = (key) => T.DEFAULT_TEMPLATES.find((t) => t.key === key) || null;
  const gated = (key) => {
    const def = builtIn(key);
    return Boolean(def && def.feature) && !featureOn(def.feature);
  };
  const copy = (v) => JSON.parse(JSON.stringify(v));

  async function getTemplate(key) {
    if (typeof key !== 'string' || !T.KEY.test(key) || gated(key)) return null;
    const saved = await db.getDocTemplate(key);
    if (saved) return { ...saved, builtIn: Boolean(builtIn(key)), custom: true };
    const def = builtIn(key);
    return def ? { ...copy(def), builtIn: true, custom: false, updatedAt: null, updatedBy: '' } : null;
  }

  async function listTemplates({ issuable = false } = {}) {
    const saved = await db.listDocTemplates();
    const keys = new Set(saved.map((t) => t.key));
    const all = [...saved.map((t) => ({ ...t, builtIn: Boolean(builtIn(t.key)), custom: true })),
      ...T.DEFAULT_TEMPLATES.filter((t) => !keys.has(t.key)).map((t) => ({ ...copy(t), builtIn: true, custom: false, updatedAt: null, updatedBy: '' }))];
    return all.filter((t) => !gated(t.key) && !(issuable && (T.UNISSUED_ONLY.has(t.key) || T.SYSTEM_ONLY.has(t.key)))).sort((a, b) => (a.builtIn === b.builtIn ? a.key.localeCompare(b.key) : a.builtIn ? -1 : 1));
  }

  function checkTemplate(key, input) {
    try {
      return T.cleanTemplate(input, { key, sources: textSources(), tableSources: tableSources(), required: languages.requiredLang(settings) });
    } catch (err) {
      if (err instanceof T.TemplateError) {
        throw fail(400, err.code === 'unknown_placeholder' ? 'unknown_placeholder' : 'invalid_fields', {
          fields: { [err.field || 'template']: err.code === 'unknown_placeholder' ? 'unknown_placeholder' : 'invalid' },
          detail: Array.isArray(err.detail) ? err.detail.join(', ') : undefined,
        });
      }
      throw err;
    }
  }

  async function saveTemplate(key, input, user) {
    const t = checkTemplate(key, input);
    const saved = await db.saveDocTemplate({ ...t, updatedAt: new Date(now()).toISOString(), updatedBy: (user && user.name) || '' });
    return { ...saved, builtIn: Boolean(builtIn(key)), custom: true };
  }

  function chooseLang(template, wanted) {
    const enabled = enabledLangs();
    const has = (l) => enabled.includes(l) && Array.isArray(template.body[l]) && template.body[l].length > 0;
    if (LANGS.includes(wanted) && has(wanted)) return wanted;
    if (has(defaultLang())) return defaultLang();
    return enabled.find(has) || LANGS.find((l) => Array.isArray(template.body[l]) && template.body[l].length) || 'en';
  }

  const langFor = (asked, subject) => (languages.known(asked) ? asked : (subject && subject.lang) || '');

  function facultyOf(subject, lang) {
    const tree = access && typeof access.tree === 'function' ? access.tree() : null;
    return pick(facultyNames(subject, tree), lang) || String(subject.faculty || '');
  }

  function institutionName(lang) {
    const inst = branding.institution || {};
    const local = String(inst.nameLocal || '').trim();
    const en = String(inst.name || '').trim();
    const fromBrand = lang === 'th' ? local || en : en || local;
    if (fromBrand) return fromBrand;
    const tree = access && typeof access.tree === 'function' ? access.tree() : null;
    const root = tree && tree.rootId && tree.byId ? tree.byId.get(tree.rootId) : null;
    return root ? pick(root.name, lang) : '';
  }

  function readFields(template, given) {
    const input = given && typeof given === 'object' && !Array.isArray(given) ? given : {};
    const out = {};
    const errors = {};
    for (const f of template.fields || []) {
      const raw = input[f.key];
      let v = typeof raw === 'string' || typeof raw === 'number' ? T.cleanText(String(raw), 300).replace(/\n+/g, ' ').trim() : '';
      if (v && f.type === 'number' && !/^-?\d{1,12}(\.\d{1,4})?$/.test(v)) errors[`fields.${f.key}`] = 'invalid';
      if (v && f.type === 'date') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) errors[`fields.${f.key}`] = 'invalid';
        else v = { date: v };
      }
      if (!v && f.required) errors[`fields.${f.key}`] = 'required';
      out[f.key] = v;
    }
    if (Object.keys(errors).length) throw fail(400, 'invalid_fields', { fields: errors });
    return out;
  }

  function valuesFor({ subject, lang, code, issuedAt, verifyUrl, fields }) {
    const values = {
      'subject.name': String(subject.name || ''),
      'subject.studentId': String(subject.studentId || ''),
      'subject.faculty': facultyOf(subject, lang),
      'issue.date': formatDate(issuedAt, lang, timeZone()),
      'issue.code': code,
      'issue.verifyUrl': verifyUrl,
      'institution.name': institutionName(lang),
    };
    for (const [k, v] of Object.entries(fields || {})) values[`field.${k}`] = v && typeof v === 'object' ? formatDate(`${v.date}T00:00:00Z`, lang, 'UTC') : v;
    return values;
  }

  function sourcesIn(blocks) {
    const wanted = new Set();
    for (const b of Array.isArray(blocks) ? blocks : []) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'table' && b.source) wanted.add(b.source);
      for (const v of Object.values(b)) {
        if (typeof v === 'string') T.placeholdersIn(v).forEach((p) => wanted.add(p));
      }
      if (b.type === 'fields' && Array.isArray(b.rows)) b.rows.forEach((r) => [r.label, r.value].forEach((s) => T.placeholdersIn(s).forEach((p) => wanted.add(p))));
      if (b.type === 'table' && Array.isArray(b.rows)) b.rows.flat().forEach((s) => T.placeholdersIn(s).forEach((p) => wanted.add(p)));
    }
    return wanted;
  }

  const sourceFeature = (name) => (SOURCES.has(name) ? SOURCES.get(name).feature : '');

  async function usesFeature(templateKey, feature, record = null) {
    const def = builtIn(templateKey);
    if (def && def.feature === feature) return true;
    const saved = typeof templateKey === 'string' && T.KEY.test(templateKey) ? await db.getDocTemplate(templateKey) : null;
    const bodies = [saved, def].filter(Boolean).flatMap((t) => Object.values(t.body || {}));
    if (bodies.some((blocks) => [...sourcesIn(blocks)].some((name) => sourceFeature(name) === feature))) return true;
    const snapshot = record ? openSnapshot(record) : null;
    return Boolean(snapshot) && Array.isArray(snapshot.sources) && snapshot.sources.some((name) => sourceFeature(name) === feature);
  }

  async function hiddenFrom(record, viewer) {
    if (!record || !viewer) return true;
    let subject;
    for (const [feature, mayRead] of READERS) {
      if (!(await usesFeature(record.templateKey, feature, record))) continue;
      if (!featureOn(feature)) return true;
      if (viewer.id === record.subjectUserId) continue;
      if (subject === undefined) subject = await db.findUserById(record.subjectUserId);
      if (mayRead(access, viewer, subject) !== true) return true;
    }
    return false;
  }

  async function sourceValues(template, lang, subject, fields, { viewer = null, preview = false } = {}) {
    const wanted = sourcesIn(template.body[lang] || []);
    const values = {};
    const tables = {};
    for (const name of wanted) {
      const src = SOURCES.get(name);
      if (!src || !featureOn(src.feature)) continue;
      const got = await src.resolve(subject, { lang, db, access, settings, features, template, fields, viewer, preview });
      if (src.kind === 'table') tables[name] = got && typeof got === 'object' ? { rows: Array.isArray(got.rows) ? got.rows : [] } : { rows: [] };
      else values[name] = got === undefined || got === null ? '' : String(got);
    }
    return { values, tables };
  }

  async function logoImage() {
    const logo = typeof branding.logo === 'string' && /^\/(?!\/)[\w\-./]+\.(png|jpe?g)$/i.test(branding.logo) ? branding.logo : '';
    if (!logo) return null;
    const file = path.join(PUBLIC_DIR, logo);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return null;
    try {
      return readImage(await fs.promises.readFile(file));
    } catch {
      return null;
    }
  }

  async function render(snapshot) {
    const fonts = loadFonts();
    const logo = snapshot.blocks.some((b) => b.type === 'image') ? await logoImage() : null;
    const images = logo ? { logo } : {};
    const qrSource = snapshot.qrText || snapshot.verifyUrl;
    const qr = qrSource ? { matrix: await qrMatrix(qrSource) } : null;
    let layout;
    try {
      layout = layoutDocument({ page: snapshot.page, blocks: snapshot.blocks, fonts, qr, images });
      if (demoSite || snapshot.demo === true) markDemo(layout, fonts);
    } catch (err) {
      if (err instanceof LayoutError) throw fail(422, err.code);
      throw err;
    }
    const pdf = writePdf(layout, {
      fonts,
      images,
      info: { title: pick(snapshot.title, snapshot.lang), subject: snapshot.code, lang: snapshot.lang, date: snapshot.issuedAt, id: snapshot.fingerprint || snapshot.code },
    });
    return { pdf, layout, fonts };
  }

  function buildSnapshot({ template, lang, code, issuedAt, verifyUrl, subject, values, tables, sources = [], keepQr = false }) {
    const verifyOn = featureOn('verify') && Boolean(verifyUrl);
    const blocks = T.resolveBlocks((template.body[lang] || []).filter((b) => verifyOn || keepQr || b.type !== 'qr'), values, tables);
    return {
      v: 1,
      templateKey: template.key,
      kind: template.kind,
      title: { ...template.name },
      lang,
      page: template.page,
      blocks,
      code,
      verifyUrl: verifyOn ? verifyUrl : '',
      subjectUserId: subject.id,
      subject: { name: values['subject.name'], studentId: values['subject.studentId'] },
      issuedAt,
      sources,
      ...(demoSite ? { demo: true } : {}),
    };
  }

  async function prepare({ template, subject, lang: wanted, fields, origin, code, viewer = null, preview = false, unissued = false, keepQr = false }) {
    const lang = chooseLang(template, wanted);
    const issuedAt = new Date(now()).toISOString();
    const verifyUrl = unissued ? '' : origin ? `${origin}/verify?code=${code}` : `/verify?code=${code}`;
    const fieldValues = readFields(template, fields);
    const base = valuesFor({ subject, lang, code, issuedAt, verifyUrl, fields: fieldValues });
    const extra = await sourceValues(template, lang, subject, fieldValues, { viewer, preview });
    const sources = [...Object.keys(extra.values), ...Object.keys(extra.tables)].sort();
    return buildSnapshot({ template, lang, code, issuedAt, verifyUrl, subject, values: { ...base, ...extra.values }, tables: extra.tables, sources, keepQr: unissued && keepQr });
  }

  async function issue({ id = null, templateKey, subjectUserId, lang, fields, issuedBy, readBy = null, source = '', origin = '' }) {
    const template = T.UNISSUED_ONLY.has(templateKey) ? null : await getTemplate(templateKey);
    if (!template) throw fail(404, 'not_found');
    const subject = typeof subjectUserId === 'string' && subjectUserId ? await db.findUserById(subjectUserId) : null;
    if (!subject) throw fail(404, 'not_found');
    const reader = readBy && typeof readBy === 'object' && readBy.id ? readBy : issuedBy;
    const viewer = reader && typeof reader === 'object' && reader.id ? (await db.findUserById(reader.id)) || null : null;
    const { ConflictError } = require('../../db');
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newCode();
      const snapshot = await prepare({ template, subject, lang: langFor(lang, subject), fields, origin, code, viewer });
      const fingerprint = fingerprintOf(snapshot);
      const { pdf } = await render({ ...snapshot, fingerprint });
      try {
        const record = await db.createIssuedDocument({
          id: typeof id === 'string' && /^doc_[A-Za-z0-9_-]{8,40}$/.test(id) ? id : `doc_${crypto.randomBytes(12).toString('base64url')}`,
          code,
          templateKey: template.key,
          title: { ...template.name },
          subjectUserId: subject.id,
          unitId: subject.orgUnitId || null,
          lang: snapshot.lang,
          fingerprint,
          snapshot: sealText('files', JSON.stringify(snapshot)),
          issuedBy: (issuedBy && issuedBy.id) || String(issuedBy || ''),
          issuedAt: snapshot.issuedAt,
          source: String(source || '').slice(0, 80),
        });
        appEvents.emit('document.issued', { documentId: record.id, templateKey: record.templateKey, subjectUserId: record.subjectUserId });
        return { document: record, pdf };
      } catch (err) {
        if (err instanceof ConflictError && err.field === 'code') continue;
        if (err instanceof ConflictError && err.field === 'id' && id) {
          const kept = await db.getIssuedDocument(id);
          if (kept) return { document: kept, pdf: null, existing: true };
        }
        throw err;
      }
    }
    throw fail(503, 'try_again');
  }

  function openSnapshot(record) {
    try {
      return JSON.parse(openText('files', record.snapshot));
    } catch {
      return null;
    }
  }

  async function pdfOf(record) {
    const snapshot = openSnapshot(record);
    if (!snapshot) throw fail(410, 'document_unreadable');
    return (await render({ ...snapshot, fingerprint: record.fingerprint })).pdf;
  }

  async function previewRender(template, wantedLang, origin = '') {
    const subject = { id: 'sample', name: '', studentId: '6900000001', faculty: '', orgUnitId: null };
    const lang = chooseLang(template, wantedLang);
    subject.name = lang === 'th' ? 'นางสาวตัวอย่าง ใจดี' : 'Sample Student';
    subject.faculty = lang === 'th' ? 'คณะตัวอย่าง' : 'Faculty of Examples';
    const fields = Object.fromEntries((template.fields || []).map((f) => [f.key, f.type === 'date' ? new Date(now()).toISOString().slice(0, 10) : f.type === 'number' ? '1' : pick(f.name, lang)]));
    const snapshot = await prepare({ template, subject, lang, fields, origin, code: SAMPLE_CODE, preview: true });
    return render({ ...snapshot, fingerprint: 'preview' });
  }

  async function preview(template, wantedLang, origin = '') {
    return (await previewRender(template, wantedLang, origin)).pdf;
  }

  async function renderUnissued({ templateKey, subject, lang: wanted, viewer = null, fields = {}, qrText = '' }) {
    const template = await getTemplate(templateKey);
    if (!template || !subject || !subject.id) throw fail(404, 'not_found');
    const keepQr = typeof qrText === 'string' && qrText.length > 0 && qrText.length <= 500;
    const snapshot = await prepare({ template, subject, lang: wanted, fields, origin: '', code: '', viewer, unissued: true, keepQr });
    return (await render({ ...snapshot, blocks: keepQr ? snapshot.blocks : snapshot.blocks.filter((b) => b.type !== 'qr'), code: '', verifyUrl: '', qrText: keepQr ? qrText : '', fingerprint: `unissued-${subject.id}-${snapshot.issuedAt}` })).pdf;
  }

  async function revoke(record, user, reason) {
    const at = new Date(now()).toISOString();
    const done = await db.revokeIssuedDocument(record.id, { by: user.id, reason, at });
    if (done && !record.revokedAt && done.revokedAt === at) appEvents.emit('document.revoked', { documentId: done.id, templateKey: done.templateKey, subjectUserId: done.subjectUserId });
    return done;
  }

  async function checkSources({ template, subject, lang: wanted, fields, viewer }) {
    await sourceValues(template, chooseLang(template, langFor(wanted, subject)), subject, readFields(template, fields), { viewer });
  }

  return {
    timeZone, checkSources, renderUnissued, usesFeature, hiddenFrom, getTemplate, listTemplates, saveTemplate, checkTemplate, checkFields: readFields, issue, pdfOf, preview, previewRender, revoke, render, prepare, openSnapshot, chooseLang, enabledLangs,
    sources: () => liveSources().map((s) => ({ name: s.name, kind: s.kind, describe: s.describe })),
  };
}

let current = null;

function bind(engine) {
  current = engine;
  return engine;
}

function engine() {
  if (!current) throw new Error('docgen: the document maker has not started (server/api/docgen.js)');
  return current;
}

module.exports = {
  registerSource,
  registerReader,
  issue: (opts) => engine().issue(opts),
  createDocgen,
  bind,
  engine,
  normalizeCode,
  newCode,
  fingerprintOf,
  formatDate,
  pick,
  loadFonts,
  qrMatrix,
  SOURCES,
  CODE,
  SAMPLE_CODE,
};
