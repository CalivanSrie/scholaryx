'use strict';

const KEY_NAME = 'SCX_ANTHROPIC_API_KEY';
const DEFAULT_URL = 'https://api.anthropic.com/v1/messages';
const MODEL = 'claude-opus-5-5';
const API_VERSION = '2026-10-21';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const TIMEOUT_MS = 90 * 1000;
const MAX_TOKENS = 16000;
const LANG_NAMES = { en: 'English', th: 'Thai' };

const KEEP = [
  /\{\{[^{}]{0,200}\}\}/g,
  /<\/?[A-Za-z][^<>]{0,500}>/g,
  /\]\([^()\s]{1,2000}\)/g,
  /\b(?:https?:\/\/|mailto:|tel:)[^\s<>"'`)\]]+/g,
  /\b[\w.%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+\b/g,
];

class TranslateError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function keptParts(text) {
  const out = [];
  for (const re of KEEP) for (const m of String(text).matchAll(re)) out.push(m[0].replace(/(?<![.,;:!?])[.,;:!?]+$/, ''));
  return out.sort();
}

function lostParts(source, draft) {
  const left = keptParts(draft);
  const lost = [];
  for (const part of keptParts(source)) {
    const i = left.indexOf(part);
    if (i < 0) lost.push(part);
    else left.splice(i, 1);
  }
  return lost;
}

function systemPrompt(from, to) {
  return [
    `You translate short public content of a university website from ${LANG_NAMES[from]} to ${LANG_NAMES[to]}.`,
    'The text comes from an announcement, a page heading, a menu, a footer or the name of a faculty, a unit or a document.',
    'Reply with the translation only: no notes, no quotes around it, no explanation, no greeting.',
    'Keep the meaning, tone and line breaks. Use the formal style a university uses for its official pages.',
    'Copy these exactly as written, without translating or changing them: anything inside double curly braces such as {{subject.name}}, web addresses, e-mail addresses, phone numbers, HTML tags, Markdown links and their targets, and codes such as course codes.',
    'Proper names of the university, its faculties and its people keep their usual official spelling in the target language.',
    'If the text is already in the target language, return it unchanged.',
  ].join('\n');
}

function createTranslator({ secret = (name) => process.env[name] || '', url = process.env.SCX_TRANSLATE_API_URL || DEFAULT_URL, fetchImpl = (...args) => fetch(...args), timeoutMs = TIMEOUT_MS, log = console } = {}) {
  const key = () => String(secret(KEY_NAME) || '').trim();
  const configured = () => key().length > 0;

  async function translate({ text, from, to }) {
    const apiKey = key();
    if (!apiKey) throw new TranslateError('translator_not_configured', 409);
    const body = {
      model: MODEL,
      max_tokens: MAX_TOKENS,
      output_config: { effort: 'medium' },
      fallbacks: 'default',
      system: systemPrompt(from, to),
      messages: [{ role: 'user', content: [{ type: 'text', text: `<text>\n${text}\n</text>` }] }],
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    let data;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': API_VERSION,
          'anthropic-beta': FALLBACK_BETA,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      data = await res.json().catch(() => null);
    } catch (err) {
      if (controller.signal.aborted) throw new TranslateError('translate_timeout', 504);
      log.warn(`[translate] the translation service could not be reached (${err && err.name ? err.name : 'error'})`);
      throw new TranslateError('translate_unreachable', 502);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const kind = data && data.error && typeof data.error.type === 'string' ? data.error.type.slice(0, 60) : '';
      log.warn(`[translate] the translation service answered ${res.status}${kind ? ` (${kind})` : ''}`);
      if (res.status === 401 || res.status === 403) throw new TranslateError('translate_key_rejected', 502);
      if (res.status === 429 || res.status === 529 || res.status >= 500) throw new TranslateError('translate_busy', 503);
      throw new TranslateError('translate_failed', 502);
    }
    if (!data || typeof data !== 'object') throw new TranslateError('translate_failed', 502);
    if (data.stop_reason === 'refusal') throw new TranslateError('translate_refused', 422);
    if (data.stop_reason === 'max_tokens') throw new TranslateError('translate_failed', 502);
    const out = (Array.isArray(data.content) ? data.content : [])
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text).join('')
      .replace(/^\s*<text>\s*/, '').replace(/(?<!\s)\s*<\/text>\s*$/, '')
      .trim();
    if (!out) throw new TranslateError('translate_failed', 502);
    if (lostParts(text, out).length) throw new TranslateError('translate_lost_markup', 422);
    return out;
  }

  return { configured, translate, model: MODEL };
}

module.exports = { createTranslator, TranslateError, lostParts, keptParts, systemPrompt, KEY_NAME, MODEL, API_VERSION, DEFAULT_URL };
