'use strict';

/**
 * Messages from the public contact pages (/contact, /qa, /feedback; server/lib/messages.js):
 *   POST /api/messages/:kind        a visitor sends one (public). The pages post plain HTML forms to their own
 *                                   address when there is no JavaScript (server/index.js); with JavaScript they
 *                                   use this route, which the API protects like every write (JSON, this site only).
 * and the inbox in the university pages' back office (/site), for the same people who edit those pages
 * (permission site.edit): list, open (marks it read), change status, answer (optionally by e-mail), publish a
 * Q&A answer on /qa, delete; and the contact pages' settings (intro, map, Q&A topics).
 * Every change is written to the change history with the message's id only, never what anyone wrote.
 */

const { HttpError } = require('../lib/http');
const { clientIp } = require('../lib/security');
const msg = require('../lib/messages');
const site = require('../lib/site-pages');
const { CONTACT_SHAPE, rejectUnknown } = require('../lib/admin-guard');

const PAGE_SIZE = 20;

function register(route, { config, settings, access, db, mail, messages }) {
  const trustProxy = Boolean((config.app.server || {}).trustProxy);
  const requireEditor = (user) => access.require(user, 'site.edit');
  const who = (req, user) => ({ by: user.id, byName: user.name, ip: clientIp(req, trustProxy) });
  const current = () => site.normalizeSettings(settings.get().sitePages);
  const mailOn = () => Boolean(mail && mail.enabled());
  const fieldError = (code, fields) => {
    const err = new HttpError(400, code);
    err.fields = fields;
    return err;
  };
  async function found(id) {
    const m = typeof id === 'string' && id.length <= 64 ? await db.getMessage(id) : null;
    if (!m) throw new HttpError(404, 'not_found');
    return m;
  }

  route('POST', '/api/messages/:kind', async ({ req, params, body }) => {
    if (!msg.KINDS.includes(params.kind)) throw new HttpError(404, 'not_found');
    await messages.submit(params.kind, body, { ip: clientIp(req, trustProxy), typed: req.typedBody || null });
    return { ok: true };
  }, { feature: 'messages', public: true });

  route('GET', '/api/site/messages', async ({ user, query }) => {
    requireEditor(user);
    const kind = msg.KINDS.includes(query.get('kind')) ? query.get('kind') : '';
    const status = msg.STATUSES.includes(query.get('status')) ? query.get('status') : '';
    const counts = await db.countMessages({ kind });
    const total = status ? counts[status] || 0 : counts.total;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(pages, /^[1-9]\d{0,4}$/.test(query.get('page') || '') ? Number(query.get('page')) : 1);
    const list = await db.listMessages({ kind, status, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
    return { messages: list.map(msg.forStaff), counts, total, page, pages, mail: mailOn(), contact: current().contact };
  }, { feature: 'messages' });

  // Opening a new message marks it read.
  route('GET', '/api/site/messages/:id', async ({ req, user, params }) => {
    requireEditor(user);
    let m = await found(params.id);
    if (m.status === 'new') {
      m = await db.updateMessage(m.id, { status: 'read' });
      settings.audit({ action: 'message_read', name: m.id, ...who(req, user) });
    }
    return { message: msg.forStaff(m), mail: mailOn() };
  }, { feature: 'messages' });

  route('POST', '/api/site/messages/:id', async ({ req, user, params, body }) => {
    requireEditor(user);
    const before = await found(params.id);
    const { patch, errors } = msg.validateUpdate(body, before);
    if (Object.keys(errors).length) throw fieldError('invalid_message', errors);
    const newAnswer = patch.answer !== undefined && patch.answer !== before.answer;
    if (newAnswer && patch.answer) {
      patch.answeredBy = user.name;
      patch.answeredAt = new Date().toISOString();
      // Writing an answer moves the message to "answered", unless staff picked another status just now.
      if (patch.status === undefined || patch.status === before.status) patch.status = 'answered';
    }
    // A Q&A without an answer cannot stay on /qa.
    if (newAnswer && !patch.answer && before.published) patch.published = false;
    const after = Object.keys(patch).length ? await db.updateMessage(before.id, patch) : before;
    if (newAnswer) settings.audit({ action: patch.answer ? 'message_answered' : 'message_answer_removed', name: after.id, ...who(req, user) });
    if (patch.status !== undefined && patch.status !== before.status && !newAnswer) settings.audit({ action: 'message_status', name: `${after.id} → ${after.status}`, ...who(req, user) });
    if (patch.published !== undefined && patch.published !== before.published) {
      settings.audit({ action: after.published ? 'message_published' : 'message_unpublished', name: after.id, ...who(req, user) });
    }
    // The answer goes by e-mail only when staff ask for it, the visitor left an address and e-mail is set up.
    const emailed = body.notify === true && Boolean(after.answer) && Boolean(after.email) && mailOn();
    if (emailed) {
      mail.messageAnswer(after, after.answer, user);
      settings.audit({ action: 'message_answer_emailed', name: after.id, ...who(req, user) });
    }
    return { message: msg.forStaff(after), emailed, mail: mailOn() };
  }, { feature: 'messages' });

  route('POST', '/api/site/messages/:id/delete', async ({ req, user, params }) => {
    requireEditor(user);
    const m = await found(params.id);
    await db.deleteMessage(m.id);
    settings.audit({ action: 'message_deleted', name: m.id, ...who(req, user) });
    return { ok: true };
  }, { feature: 'messages' });

  route('POST', '/api/site/contact', async ({ req, user, body }) => {
    requireEditor(user);
    rejectUnknown(body, CONTACT_SHAPE);
    const before = current();
    const { value, errors } = msg.validateContactSettings(body);
    if (Object.keys(errors).length) throw fieldError('invalid_settings', errors);
    settings.saveOverrides({ ...settings.getOverrides(), sitePages: { ...before, contact: value } });
    settings.audit({ action: 'contact_settings_saved', ...who(req, user) });
    return { contact: current().contact };
  }, { feature: 'messages' });
}

module.exports = { register };
