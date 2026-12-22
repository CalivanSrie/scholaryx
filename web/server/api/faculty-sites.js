'use strict';

/**
 * Back office for each faculty's own pages (/<folder>/<code>/), in /site.
 *   - admins and all-faculty staff (site.edit): see, add, change and remove every faculty site
 *   - staff of some faculties (faculty.site): see and change only their own faculties' sites, and only
 *     upload into those faculties' folders; they cannot add, remove or rename a faculty site
 * A faculty site someone may not edit answers "not found", so its existence is not revealed either.
 */

const { HttpError } = require('../lib/http');
const { inspect } = require('../lib/uploads');
const { clientIp } = require('../lib/security');
const fac = require('../lib/faculty-sites');
const { groupsToText } = require('../lib/blocks');
const { asText } = require('../lib/text');
const languages = require('../lib/languages');

function register(route, { config, settings, access, facultySites, siteMedia }) {
  const trustProxy = Boolean((config.app.server || {}).trustProxy);
  const who = (req, user) => ({ by: user.id, byName: user.name, ip: clientIp(req, trustProxy) });
  const mayEdit = (user, site) => access.canEditSite(user, site);
  const manager = (user) => access.can(user, 'site.edit');
  const fieldError = (fields) => {
    const err = new HttpError(400, 'invalid_faculty_site');
    err.fields = fields;
    return err;
  };
  // For the editor: where each picture or clip is, and a list's groups as the lines typed in the form.
  const url = (s, file) => (file ? `/media/${s.code}/${file}` : '');
  const withUrls = (s) => ({
    ...s,
    coverUrl: url(s, s.cover),
    blocks: forEditor(s, s.blocks),
    pages: s.pages.map((p) => ({ ...p, blocks: forEditor(s, p.blocks) })),
  });
  function forEditor(s, blocks) {
    return blocks.map((x) => ({
      ...x,
      ...(x.image !== undefined ? { imageUrl: url(s, x.image) } : {}),
      ...(x.video !== undefined ? { videoUrl: url(s, x.video) } : {}),
      ...(x.type === 'list' ? { text: Object.fromEntries(Object.entries(x.groups).map(([l, g]) => [l, groupsToText(g)])) } : {}),
    }));
  }

  /** The faculty site this account may edit, or "not found". */
  function editable(user, code) {
    access.require(user, 'faculty.site');
    const site = facultySites.get(code);
    if (!site || !mayEdit(user, site)) throw new HttpError(404, 'not_found');
    return site;
  }

  const snapshot = (user) => {
    const landing = (settings.get().landing || {}).programs || {};
    return {
      canManage: manager(user),
      canEditSite: manager(user),
      folder: ((settings.get().sitePages || {}).folder) || 'edu',
      faculties: facultySites.list().filter((s) => mayEdit(user, s)).map((s) => ({
        code: s.code, kind: s.kind, faculty: s.faculty, published: s.published, updatedAt: s.updatedAt, updatedBy: s.updatedBy,
      })),
      kinds: fac.KINDS,
      // Names offered when an admin adds a site: the faculties listed on /programs (any other name may be typed).
      programs: manager(user) ? (Array.isArray(landing.list) ? landing.list : []).map((p) => p.name).filter((n) => n && (n.th || n.en)) : [],
    };
  };

  route('GET', '/api/site/faculties', async ({ user }) => {
    access.require(user, 'faculty.site');
    return snapshot(user);
  }, { feature: 'facultySites' });

  route('GET', '/api/site/faculties/:code', async ({ user, params }) => ({ site: withUrls(editable(user, params.code)) }), { feature: 'facultySites' });

  route('POST', '/api/site/faculties', async ({ req, user, body }) => {
    access.require(user, 'site.edit');
    const code = typeof body.code === 'string' ? body.code.trim().toLowerCase() : '';
    const faculty = { th: asText((body.faculty || {}).th).trim(), en: asText((body.faculty || {}).en).trim() };
    const fields = {};
    if (!fac.CODE.test(code)) fields.code = 'bad_code';
    else if (fac.CODE_RESERVED.has(code) || facultySites.exists(code)) fields.code = 'code_taken';
    if (languages.textMissing(faculty, settings)) fields[`faculty.${languages.requiredLang(settings)}`] = 'required';
    if (Object.keys(fields).length) throw fieldError(fields);
    const kind = fac.KINDS.includes(body.kind) ? body.kind : 'faculty';
    const site = facultySites.save({ code, kind, faculty, published: false, updatedAt: new Date().toISOString(), updatedBy: user.name });
    settings.audit({ action: 'faculty_site_added', name: code, ...who(req, user) });
    return { site: withUrls(site), ...snapshot(user) };
  }, { feature: 'facultySites' });

  route('POST', '/api/site/faculties/:code', async ({ req, user, params, body }) => {
    const current = editable(user, params.code);
    const input = { ...body };
    // Only admins and all-faculty staff rename a faculty or unit or change its kind; its own staff cannot.
    if (!manager(user)) {
      delete input.faculty;
      delete input.kind;
    }
    const { value, errors } = fac.validateFacultySite(input, current, (file) => facultySites.mediaHas(current.code, file), settings);
    if (input.faculty && languages.textMissing(value.faculty, settings)) errors[`faculty.${languages.requiredLang(settings)}`] = 'required';
    if (Object.keys(errors).length) throw fieldError(errors);
    const files = siteMedia.namesIn(current);
    const saved = facultySites.save({ ...value, updatedAt: new Date().toISOString(), updatedBy: user.name });
    siteMedia.dropFaculty(current.code, files);
    settings.audit({ action: 'faculty_site_saved', name: current.code, ...who(req, user) });
    return { site: withUrls(saved), ...snapshot(user) };
  }, { feature: 'facultySites' });

  route('POST', '/api/site/faculties/:code/delete', async ({ req, user, params }) => {
    access.require(user, 'site.edit');
    if (!facultySites.remove(params.code)) throw new HttpError(404, 'not_found');
    settings.audit({ action: 'faculty_site_removed', name: params.code, ...who(req, user) });
    return snapshot(user);
  }, { feature: 'facultySites' });

  // Pictures (WebP) and clips (WebM) for one faculty: checked like every upload, saved in that faculty's folder only.
  route('POST', '/api/site/faculties/:code/media/image', async ({ user, params, body, purpose }) => {
    const site = editable(user, params.code);
    const type = inspect(body, purpose);
    return { ...facultySites.saveMedia(site.code, body, 'webp'), width: type.width, height: type.height };
  }, { feature: 'facultySites', upload: 'siteImage' });

  route('POST', '/api/site/faculties/:code/media/video', async ({ user, params, body, purpose }) => {
    const site = editable(user, params.code);
    inspect(body, purpose);
    return facultySites.saveMedia(site.code, body, 'webm');
  }, { feature: 'facultySites', upload: 'siteVideo' });
}

module.exports = { register };
