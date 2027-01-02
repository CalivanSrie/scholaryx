'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { clientIp } = require('../lib/security');
const { createRateLimiter } = require('../lib/rate-limit');
const languages = require('../lib/languages');
const translate = require('../lib/translate');
require('../lib/translate/sources');
const { createTranslator, TranslateError } = require('../lib/translate/claude');
const { ANY, rejectUnknown } = require('../lib/admin-guard');

const MAX_CHARS = 4000;
const PAGE_MAX = 200;
const PAGE_DEFAULT = 50;
const hourly = () => {
  const n = Number(process.env.SCX_TRANSLATE_HOURLY);
  return Number.isInteger(n) && n > 0 && n <= 10000 ? n : 30;
};

const invalid = (field, code = 'invalid') => {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = { [field]: code };
  return err;
};

function register(route, ctx) {
  const { db, auth, config, settings, access, mail = null } = ctx;
  const trustProxy = Boolean((config.app.server || {}).trustProxy);
  const proof = createProof({ db, auth, mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const translator = ctx.translator || createTranslator({ secret: (name) => settings.secret(name) });
  const drafts = createRateLimiter({ max: hourly(), windowMinutes: 60 });
  const who = (req, user) => ({ by: user.id, byName: user.name, ip: clientIp(req, trustProxy) });
  const langOf = (v, field) => {
    if (!translate.LANGS.includes(v)) throw invalid(field);
    return v;
  };
  const sourceOf = (key) => {
    const s = translate.source(ctx, key);
    if (!s) throw new HttpError(404, 'not_found');
    return s;
  };
  const fieldOf = async (s, id, path) => {
    if ((typeof id !== 'string' && typeof id !== 'number') || typeof path !== 'string' || !path) throw new HttpError(404, 'not_found');
    const found = await translate.findField(ctx, s, String(id).slice(0, 200), path.slice(0, 200));
    if (!found) throw new HttpError(404, 'not_found');
    return found;
  };

  route('GET', '/api/admin/translate/missing', async ({ user, query }) => {
    access.require(user, 'translate.use');
    const lang = query.get('lang') || 'en';
    if (!translate.LANGS.includes(lang)) throw invalid('lang');
    const only = query.get('source') || '';
    if (only && !translate.source(ctx, only)) throw invalid('source');
    const offset = Math.max(0, Math.min(1e6, Number.parseInt(query.get('offset'), 10) || 0));
    const limitRaw = Number.parseInt(query.get('limit'), 10);
    const limit = Number.isInteger(limitRaw) && limitRaw >= 0 ? Math.min(PAGE_MAX, limitRaw) : PAGE_DEFAULT;
    const { list, counts } = await translate.missing(ctx, { lang, only });
    const draft = translator.configured();
    return {
      lang,
      langs: languages.enabled(settings),
      count: list.length,
      offset,
      limit,
      draft,
      maxChars: MAX_CHARS,
      sources: translate.sources(ctx).map((s) => ({ key: s.key, name: s.name, public: s.public, count: counts[s.key] || 0 })),
      items: list.slice(offset, offset + limit).map((x) => ({ ...x, canDraft: draft && x.public })),
    };
  }, { feature: 'translator' });

  route('POST', '/api/admin/translate/draft', async ({ req, user, body }) => {
    access.require(user, 'translate.use');
    rejectUnknown(body, { source: ANY, id: ANY, path: ANY, from: ANY, to: ANY }, { code: 'invalid_fields' });
    if (!translator.configured()) throw new HttpError(409, 'translator_not_configured');
    const s = sourceOf(body.source);
    if (!s.public) throw new HttpError(403, 'translate_not_public');
    const from = langOf(body.from, 'from');
    const to = langOf(body.to, 'to');
    if (from === to) throw invalid('to', 'same_language');
    const { field } = await fieldOf(s, body.id, body.path);
    if (field.byHand) throw new HttpError(403, 'translate_not_public');
    const text = String(field.value[from] || '').trim();
    if (!text) throw new HttpError(400, 'translate_nothing');
    if (text.length > MAX_CHARS) throw new HttpError(400, 'translate_too_long');
    const wait = drafts.take(user.id);
    if (wait) {
      const err = new HttpError(429, 'translate_limit');
      err.retryAfter = wait;
      throw err;
    }
    settings.audit({ action: 'translation_requested', name: `${s.key} · ${String(body.id)} · ${field.path} · ${from}→${to} · ${text.length}`, source: s.key, item: String(body.id), path: field.path, from, to, chars: text.length, ...who(req, user) });
    try {
      const out = await translator.translate({ text, from, to });
      return { text: out.slice(0, Math.max(field.max, MAX_CHARS)), from, to, chars: text.length };
    } catch (err) {
      if (err instanceof TranslateError) throw new HttpError(err.status, err.code);
      throw err;
    }
  }, { feature: 'translator' });

  route('POST', '/api/admin/translate/save', async ({ req, user, body }) => {
    access.require(user, 'translate.use');
    rejectUnknown(body, { source: ANY, id: ANY, path: ANY, lang: ANY, text: ANY, replace: ANY }, { code: 'invalid_fields' });
    const s = sourceOf(body.source);
    const lang = langOf(body.lang, 'lang');
    if (typeof body.text !== 'string') throw invalid('text', 'required');
    const { field } = await fieldOf(s, body.id, body.path);
    const raw = field.multiline ? body.text.replace(/\r\n?/g, '\n') : body.text.replace(/[\r\n]+/g, ' ');
    const typed = raw.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim();
    const text = s.clean ? String(s.clean(typed, field) || '').trim() : typed;
    if (!text) throw invalid('text', 'required');
    if (text.length > field.max) throw invalid('text', 'too_long');
    const had = String(field.value[lang] || '').trim();
    if (had && body.replace !== true) throw new HttpError(409, 'translation_exists');
    if (had || s.proof) await proof.prove(req, user, body);
    if (!(await s.save(ctx, String(body.id), field.path, lang, text, user))) throw new HttpError(404, 'not_found');
    const after = await translate.findField(ctx, s, String(body.id), field.path);
    settings.audit({ action: 'translation_saved', name: `${s.key} · ${String(body.id)} · ${field.path} · ${lang}`, source: s.key, item: String(body.id), path: field.path, lang, replaced: Boolean(had), ...who(req, user) });
    return { ok: true, value: after ? after.field.value : null };
  }, { feature: 'translator' });
}

module.exports = { register, MAX_CHARS };
