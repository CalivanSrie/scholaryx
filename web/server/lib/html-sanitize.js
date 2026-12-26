'use strict';

/**
 * Keeps only safe HTML for the public university pages. Used when a page is saved, when an .html file
 * is brought into the editor, and again when the page is shown, so even a hand-edited file cannot slip
 * anything through.
 *
 * Allow-list only: tags not listed are dropped (their text stays); script, style, iframe, object, embed,
 * form, svg, math, template and the like are dropped WITH their content; every attribute not listed is
 * dropped, including all on* handlers, style and class. Links must be http(s), mailto: or a path on this
 * site; pictures and clips must be files uploaded to this site (/media/…). Pictures get lazy loading,
 * clips get controls and load only their first frame until played.
 */

const { isLinkAllowed } = require('./landing');

const MEDIA_SRC = /^\/media\/[0-9a-f]{20}\.(webp|webm)$/;
const VOID_TAGS = new Set(['br', 'hr', 'img', 'source']);
// tag → allowed attributes
const TAGS = {
  p: [], br: [], hr: [], h2: [], h3: [], h4: [],
  strong: [], b: [], em: [], i: [], u: [], s: [], mark: [], small: [], sub: [], sup: [],
  blockquote: [], ul: [], ol: ['start'], li: [], code: [], pre: [],
  a: ['href', 'title'], img: ['src', 'alt', 'width', 'height', 'title'], video: ['src', 'poster', 'width', 'height', 'title'],
  figure: [], figcaption: [], table: [], caption: [], thead: [], tbody: [], tfoot: [], tr: [],
  th: ['colspan', 'rowspan', 'scope'], td: ['colspan', 'rowspan'], div: [], span: [],
};
const RENAME = { h1: 'h2', h5: 'h4', h6: 'h4', article: 'div', section: 'div', header: 'div', footer: 'div', main: 'div', center: 'div', font: 'span' };
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'applet', 'form', 'svg', 'math', 'template', 'noscript', 'noembed', 'noframes', 'frameset', 'frame', 'textarea', 'select', 'button', 'title', 'head', 'xmp', 'plaintext', 'canvas', 'audio', 'map']);
const DROP_ALONE = new Set(['embed', 'frame']);
const MAX_LENGTH = 300 * 1024;
const MAX_DEPTH = 40;

const escText = (s) => s.replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]{1,30}|#\d{1,7}|#x[0-9a-fA-F]{1,6});)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const SELF_CLOSING = new Set(['svg', 'math']);
const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Turns entities in an attribute value back into text, so "&#106;avascript:" is seen for what it is. */
function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d{1,7});?/g, (_, d) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
    .replace(/&(?:(amp|lt|gt|quot)(?:;|(?![=a-z0-9]))|(apos|colon|tab|newline);)/gi, (_, a, b) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', tab: '\t', newline: '\n' }[(a || b).toLowerCase()]));
}

function parseAttrs(text) {
  const out = {};
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(text))) {
    const name = m[1].toLowerCase();
    if (!(name in out)) out[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/** The attributes kept for one tag, already escaped. */
function cleanAttrs(tag, attrs) {
  const kept = [];
  for (const name of TAGS[tag]) {
    if (!(name in attrs)) continue;
    const raw = attrs[name].replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (name === 'href') {
      if (!(isLinkAllowed(raw) || /^mailto:[^\s<>"']{3,200}$/i.test(raw))) continue;
      kept.push(`href="${escAttr(raw)}"`);
      if (/^https?:\/\//i.test(raw)) kept.push('target="_blank"', 'rel="noopener noreferrer nofollow"');
    } else if (name === 'src' || name === 'poster') {
      if (!MEDIA_SRC.test(raw)) continue;
      if (name === 'poster' && !raw.endsWith('.webp')) continue;
      if (tag === 'img' && !raw.endsWith('.webp')) continue;
      if (tag === 'video' && name === 'src' && !raw.endsWith('.webm')) continue;
      kept.push(`${name}="${escAttr(raw)}"`);
    } else if (['width', 'height', 'colspan', 'rowspan', 'start'].includes(name)) {
      const n = Number(raw);
      if (Number.isInteger(n) && n > 0 && n <= 10000) kept.push(`${name}="${n}"`);
    } else if (name === 'scope') {
      if (['row', 'col', 'rowgroup', 'colgroup'].includes(raw.toLowerCase())) kept.push(`scope="${raw.toLowerCase()}"`);
    } else {
      kept.push(`${name}="${escAttr(raw.slice(0, 300))}"`);
    }
  }
  if (tag === 'img') kept.push('loading="lazy"', 'decoding="async"');
  if (tag === 'video') kept.push('controls', 'preload="metadata"', 'playsinline');
  return kept;
}

/**
 * @param {string} html anything
 * @returns {string} safe HTML
 */
function sanitizeHtml(html) {
  const input = String(html || '').slice(0, MAX_LENGTH).replace(/\0/g, '');
  const out = [];
  const stack = [];
  let dropping = null; // the tag whose content is being thrown away
  let dropDepth = 0;
  const tokens = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>?|<\?[^>]*>?|<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>|<|[^<]+/g;
  let m;
  while ((m = tokens.exec(input))) {
    const token = m[0];
    if (token.startsWith('<!') || token.startsWith('<?')) continue; // comments, doctype, CDATA, processing
    if (m[1]) {
      const closing = token.startsWith('</');
      let tag = m[1].toLowerCase();
      if (dropping) {
        const alone = !closing && SELF_CLOSING.has(tag) && token.endsWith('/>');
        if (tag === dropping && !alone) dropDepth += closing ? -1 : 1;
        if (dropDepth <= 0) dropping = null;
        continue;
      }
      if (DROP_WITH_CONTENT.has(tag)) {
        if (!closing && !DROP_ALONE.has(tag) && !token.endsWith('/>')) {
          dropping = tag;
          dropDepth = 1;
        }
        continue;
      }
      tag = RENAME[tag] || tag;
      if (!TAGS[tag]) continue; // unknown tag: drop the tag, keep its text
      if (closing) {
        const at = stack.lastIndexOf(tag);
        if (at === -1) continue;
        while (stack.length > at) out.push(`</${stack.pop()}>`);
        continue;
      }
      const attrs = cleanAttrs(tag, parseAttrs(m[2] || ''));
      if ((tag === 'img' || tag === 'video') && !attrs.some((a) => a.startsWith('src='))) continue; // nothing to show
      out.push(`<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>`);
      if (!VOID_TAGS.has(tag)) {
        if (stack.length >= MAX_DEPTH) {
          out.pop();
          continue;
        }
        stack.push(tag);
      }
      continue;
    }
    if (dropping) continue;
    out.push(escText(token));
  }
  while (stack.length) out.push(`</${stack.pop()}>`);
  return out.join('');
}

/** Plain text from safe HTML (search, descriptions). */
const textOf = (html) => decodeEntities(String(html || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

module.exports = { sanitizeHtml, textOf, MEDIA_SRC };
