'use strict';

/**
 * Back office for the public university pages (/<folder>/, /edu/ by default): posts, the folder's home
 * page, pictures (WebP) and clips (WebM), menu, highlighted button and slides. Admins and all-faculty
 * staff (permission site.edit); only admins change the folder name or switch the pages off.
 * The pages themselves are made on the server (server/lib/landing-page.js).
 */

const { HttpError } = require('../lib/http');
const { cleanName } = require('../lib/uploads');
const { checkUpload } = require('../lib/file-checks/pool');
const { clientIp } = require('../lib/security');
const { blockErrors, blocksForEditor, MAX_SITE_JSON } = require('../lib/blocks');
const site = require('../lib/site-pages');
const { createProof } = require('../lib/proof');
const { SITE_SHAPE, rejectUnknown } = require('../lib/admin-guard');
const { nameMissing } = require('../lib/languages');

function register(route, { db, auth, config, settings, access, sitePages, siteMedia, mail = null }) {
  const trustProxy = Boolean((config.app.server || {}).trustProxy);
  const requireEditor = (user) => access.require(user, 'site.edit');
  const bare = (v) => (typeof v === 'string' ? v.replace(/[<>]/g, '') : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, bare(x)])) : v);
  const current = () => site.normalizeSettings(settings.get().sitePages);
  const who = (req, user) => ({ by: user.id, byName: user.name, ip: clientIp(req, trustProxy) });
  const proof = createProof({ db, auth, mail, audit: (user, req, entry) => settings.audit({ ...entry, ...who(req, user) }) });
  const summary = (p) => ({
    slug: p.slug, title: p.title, summary: p.summary, categories: p.categories, published: p.published, pinned: p.pinned,
    createdAt: p.createdAt, updatedAt: p.updatedAt, cover: p.cover, coverUrl: site.mediaUrl(p.cover), views: sitePages.views.get(p.slug),
  });
  // For the editor: where each picture or clip is, and a list's groups as the lines typed in the form.
  const withUrls = (p) => ({
    ...p,
    coverUrl: site.mediaUrl(p.cover),
    attachments: p.attachments.map((a) => ({ ...a, url: site.mediaUrl(a.file) })),
    blocks: blocksForEditor(p.blocks, site.mediaUrl),
  });
  const snapshot = (user) => {
    const home = sitePages.get('index');
    return {
      settings: current(),
      canChangeFolder: access.can(user, 'admin.settings'),
      home: home ? summary(home) : null,
      pages: sitePages.list().map(summary),
    };
  };
  const fieldError = (fields) => {
    const err = new HttpError(400, 'invalid_page');
    err.fields = fields;
    return err;
  };

  route('GET', '/api/site', async ({ user }) => {
    requireEditor(user);
    return snapshot(user);
  }, { feature: 'website' });

  route('GET', '/api/site/pages/:slug', async ({ user, params }) => {
    requireEditor(user);
    const page = sitePages.get(params.slug);
    if (!page) throw new HttpError(404, 'not_found');
    return { page: withUrls(page) };
  }, { feature: 'website' });

  route('POST', '/api/site/pages', async ({ req, user, body }) => {
    requireEditor(user);
    // A post's address is its number, given here in order (/edu/1, /edu/2, …) and never changed.
    // "index" is the folder's home page. Any address the form sends for a new post is ignored.
    const original = typeof body.original === 'string' ? body.original : '';
    const isHome = original === 'index' || (!original && body.slug === 'index');
    // The content is ready-made blocks only (server/lib/blocks.js); HTML sent by anyone is never kept.
    const problems = blockErrors(body.blocks);
    // Judged on the words of the title: one made only of "<", ">" or control characters is empty.
    if (nameMissing(site.normalizePage({ title: bare(body.title), summary: body.summary, blocks: Array.isArray(body.blocks) ? body.blocks : [] }).title, settings)) problems.title = 'required';
    if (Object.keys(problems).length) throw fieldError(problems);
    const before = original ? sitePages.get(original) : (isHome ? sitePages.get('index') : null);
    if (original && !before) throw new HttpError(404, 'not_found');
    const slug = isHome ? 'index' : original || sitePages.nextNumber();
    const dropped = before ? sitePages.mediaNames(slug) : new Set();
    const now = new Date().toISOString();
    const saved = sitePages.save({
      slug,
      title: body.title,
      summary: body.summary,
      categories: body.categories,
      // Only files that were really uploaded here (checked PDFs) can be offered for download.
      attachments: (Array.isArray(body.attachments) ? body.attachments : []).filter((a) => a && sitePages.hasMedia(a.file)),
      blocks: Array.isArray(body.blocks) ? body.blocks : [],
      cover: body.cover,
      published: body.published !== false,
      pinned: body.pinned === true,
      aiPictures: body.aiPictures === undefined ? Boolean(before && before.aiPictures) : body.aiPictures,
      createdAt: before ? before.createdAt : now,
      updatedAt: now,
      author: before && before.author ? before.author : user.name,
    });
    siteMedia.dropSite(dropped);
    settings.audit({ action: 'site_page_saved', name: slug, ...who(req, user) });
    return { page: withUrls(saved), ...snapshot(user) };
  }, { feature: 'website', maxJson: MAX_SITE_JSON });

  route('POST', '/api/site/pages/:slug/delete', async ({ req, user, params }) => {
    requireEditor(user);
    const files = sitePages.mediaNames(params.slug);
    if (!sitePages.remove(params.slug)) throw new HttpError(404, 'not_found');
    siteMedia.dropSite(files);
    sitePages.views.drop(params.slug);
    settings.audit({ action: 'site_page_deleted', name: params.slug, ...who(req, user) });
    return snapshot(user);
  }, { feature: 'website' });

  route('POST', '/api/site/media/image', async ({ user, body, purpose }) => {
    requireEditor(user);
    const type = await checkUpload(body, purpose);
    return { ...sitePages.saveMedia(body, 'webp'), width: type.width, height: type.height };
  }, { feature: 'website', upload: 'siteImage' });

  // A PDF to download under a post (an announcement, a list of names). Checked like every PDF here:
  // no scripts, no links that open other files, nothing hidden after the end.
  route('POST', '/api/site/media/file', async ({ req, user, body, purpose }) => {
    requireEditor(user);
    await checkUpload(body, purpose);
    return { ...sitePages.saveMedia(body, 'pdf'), name: cleanName(req.headers['x-file-name'], 'pdf'), size: body.length };
  }, { feature: 'website', upload: 'siteFile' });

  route('POST', '/api/site/media/video', async ({ user, body, purpose }) => {
    requireEditor(user);
    await checkUpload(body, purpose);
    return sitePages.saveMedia(body, 'webm');
  }, { feature: 'website', upload: 'siteVideo' });

  route('POST', '/api/site/slides', async ({ req, user, body, purpose }) => {
    requireEditor(user);
    const type = await checkUpload(body, purpose);
    if (type.width < type.height) throw new HttpError(422, 'banner_not_wide');
    const now = current();
    if (now.slides.length >= 10) throw new HttpError(400, 'too_many');
    const { file } = sitePages.saveMedia(body, 'webp');
    const slides = now.slides.filter((s) => s.file !== file).concat({ file, width: type.width, height: type.height, alt: '', link: '' });
    settings.saveOverrides({ ...settings.getOverrides(), sitePages: { ...now, slides } });
    settings.audit({ action: 'site_slide_added', name: file, ...who(req, user) });
    return snapshot(user);
  }, { feature: 'website', upload: 'siteImage' });

  route('POST', '/api/site/settings', async ({ req, user, body }) => {
    requireEditor(user);
    rejectUnknown(body, SITE_SHAPE);
    const before = current();
    const input = { ...body };
    // Only admins move the folder or switch the pages off; others keep what is there.
    input.enabled = before.enabled;
    if (!access.can(user, 'admin.settings')) input.folder = before.folder;
    const { value, errors } = site.validateSettings(input, before);
    if (Object.keys(errors).length) {
      const err = new HttpError(400, 'invalid_settings');
      err.fields = errors;
      throw err;
    }
    if (value.folder !== before.folder) await proof.prove(req, user, body);
    const files = siteMedia.namesIn(settings.get().sitePages);
    settings.saveOverrides({ ...settings.getOverrides(), sitePages: value });
    siteMedia.dropSite(files);
    settings.audit({ action: 'site_settings_saved', ...(value.folder !== before.folder ? { name: `folder ${before.folder} → ${value.folder}` } : {}), ...who(req, user) });
    return snapshot(user);
  }, { feature: 'website' });
}

module.exports = { register };
