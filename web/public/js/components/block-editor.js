// The content of every page (posts, the university home page, faculty pages) is built here from
// ready-made blocks: text, list, picture, clip, map and contact. Each block is a few plain fields; no HTML
// is typed, pasted or imported anywhere, and the server checks every field again (server/lib/blocks.js)
// and writes all the HTML itself.
import { h, icon } from '../core/dom.js';
import { t, LANGUAGES } from '../core/i18n.js';
import { UPLOAD_RULES } from '../core/upload-rules.js';

export const BLOCK_TYPES = ['text', 'list', 'image', 'video', 'map', 'contact'];
const MAX_BLOCKS = 20;
const ICONS = { text: 'docs', list: 'clipboard', image: 'camera', video: 'eye', map: 'building', contact: 'mail' };

const blank = (type) => ({
  text: { type, title: {}, body: {}, image: '', imageUrl: '', side: 'right' },
  list: { type, title: {}, text: {}, image: '', imageUrl: '', side: 'left' },
  image: { type, title: {}, image: '', imageUrl: '', caption: {} },
  video: { type, title: {}, video: '', videoUrl: '', caption: {} },
  map: { type, title: {}, place: {}, address: {}, map: '' },
  contact: { type, title: {}, address: {}, phone: '', email: [], website: '' },
}[type]);
const LANG_KEYS = { title: '', body: '\n\n', text: '', caption: '', place: '', address: '\n' };
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const asLangText = (v, joiner) => {
  const one = (x) => (Array.isArray(x) ? x.filter((s) => typeof s === 'string').join(joiner) : typeof x === 'string' ? x : '');
  if (isPlain(v)) return Object.fromEntries(Object.entries(v).map(([code, x]) => [code, one(x)]));
  return one(v) ? { [LANGUAGES[0] ? LANGUAGES[0].code : 'en']: one(v) } : {};
};

/**
 * @param {HTMLElement} root  where the blocks and the "add" buttons go
 * @param {{ upload: (kind: 'image'|'video', file: File) => Promise<{file: string, url: string}|null> }} options
 */
export function createBlockEditor(root, { upload }) {
  let blocks = [];
  const list = h('ol', { class: 'bk-ed__list' });
  const adders = h('div', { class: 'bk-ed__add', role: 'group', 'aria-label': t('blocks.add') },
    h('span', { class: 'bk-ed__add-label' }, t('blocks.add')),
    ...BLOCK_TYPES.map((type) => h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => add(type) }, icon(ICONS[type]), h('span', {}, t(`blocks.type.${type}`)))));
  root.replaceChildren(list, adders);

  function add(type) {
    if (blocks.length >= MAX_BLOCKS) return;
    blocks.push(blank(type));
    draw();
    const last = list.lastElementChild;
    if (last) last.querySelector('input, textarea')?.focus();
  }

  function move(i, by) {
    const j = i + by;
    if (j < 0 || j >= blocks.length) return;
    [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
    draw();
  }

  const field = (label, control, hint) => h('label', { class: 'field' }, h('span', { class: 'field__label' }, label), control, hint ? h('span', { class: 'field__hint' }, hint) : null);
  const input = (b, key, attrs = {}) => h('input', { class: 'field__input', value: b[key] || '', autocomplete: 'off', ...attrs, oninput: (e) => { b[key] = e.target.value; } });
  const byLang = (b, key, label, { rows = 0, hint = '', ...attrs } = {}) => h('div', { class: `bk-ed__langs${rows ? ' bk-ed__langs--area' : ''}` },
    ...LANGUAGES.map((l) => {
      const value = (b[key] || {})[l.code] || '';
      const set = (e) => { b[key] = { ...(b[key] || {}), [l.code]: e.target.value }; };
      const control = rows
        ? h('textarea', { class: 'field__input bk-ed__area', rows, lang: l.code, ...attrs, oninput: set }, value)
        : h('input', { class: 'field__input', value, lang: l.code, autocomplete: 'off', ...attrs, oninput: set });
      return h('label', { class: 'field', 'data-lang': l.code }, h('span', { class: 'field__label' }, t('bisite.inLang', { field: label, lang: l.label })), control, hint ? h('span', { class: 'field__hint' }, hint) : null);
    }));

  function mediaPicker(b, kind) {
    const fileKey = kind === 'video' ? 'video' : 'image';
    const urlKey = `${fileKey}Url`;
    const preview = b[urlKey]
      ? (kind === 'video' ? h('video', { src: b[urlKey], controls: true, preload: 'metadata' }) : h('img', { src: b[urlKey], alt: '' }))
      : h('span', { class: 'landing__empty' }, t(kind === 'video' ? 'blocks.noVideo' : 'blocks.noImage'));
    const chooser = h('input', { type: 'file', hidden: true, accept: (kind === 'video' ? UPLOAD_RULES.siteVideo : UPLOAD_RULES.siteImage).accept });
    chooser.addEventListener('change', async () => {
      const file = chooser.files && chooser.files[0];
      chooser.value = '';
      if (!file) return;
      const r = await upload(kind, file);
      if (r) {
        b[fileKey] = r.file;
        b[urlKey] = r.url;
        draw();
      }
    });
    return h('div', { class: 'bk-ed__media' },
      h('div', { class: 'bk-ed__preview' }, preview),
      h('div', { class: 'se-cover__actions' },
        h('label', { class: 'btn btn--outline btn--sm' }, h('span', {}, t(kind === 'video' ? 'blocks.chooseVideo' : 'blocks.chooseImage')), chooser),
        b[fileKey] ? h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', onclick: () => { b[fileKey] = ''; b[urlKey] = ''; draw(); } }, t('blocks.removeMedia')) : null),
      h('span', { class: 'field__hint' }, t(kind === 'video' ? 'siteEdit.videoRules' : 'siteEdit.imageRules')));
  }

  const sidePicker = (b) => h('label', { class: 'field' }, h('span', { class: 'field__label' }, t('blocks.side')),
    h('select', { class: 'field__input', onchange: (e) => { b.side = e.target.value; } },
      h('option', { value: 'left', selected: b.side === 'left' }, t('blocks.sideLeft')),
      h('option', { value: 'right', selected: b.side === 'right' }, t('blocks.sideRight'))));

  function fields(b) {
    const title = byLang(b, 'title', t('blocks.title'), { maxlength: 150 });
    switch (b.type) {
      case 'text':
        return [title,
          byLang(b, 'body', t('blocks.body'), { rows: 8, maxlength: 20000 }),
          h('p', { class: 'field__hint' }, t('blocks.bodyHint')),
          mediaPicker(b, 'image'), sidePicker(b)];
      case 'list':
        return [title,
          byLang(b, 'text', t('blocks.items'), { rows: 8, maxlength: 8000, spellcheck: 'false' }),
          h('p', { class: 'field__hint' }, t('blocks.itemsHint')),
          mediaPicker(b, 'image'), sidePicker(b)];
      case 'image':
        return [title, mediaPicker(b, 'image'), byLang(b, 'caption', t('blocks.caption'), { maxlength: 200 })];
      case 'video':
        return [title, mediaPicker(b, 'video'), byLang(b, 'caption', t('blocks.caption'), { maxlength: 200 })];
      case 'map':
        return [title,
          byLang(b, 'place', t('blocks.place'), { maxlength: 150 }),
          byLang(b, 'address', t('blocks.address'), { rows: 3, maxlength: 800 }),
          field(t('blocks.mapLink'), input(b, 'map', { inputmode: 'url', spellcheck: 'false', placeholder: 'https://www.google.com/maps/embed?pb=…' }), t('blocks.mapHint'))];
      default:
        return [title,
          byLang(b, 'address', t('blocks.address'), { rows: 3, maxlength: 800 }),
          field(t('blocks.phone'), input(b, 'phone', { maxlength: 80, inputmode: 'tel' })),
          field(t('blocks.email'), input(b, 'emailText', { value: (b.email || []).join(', '), maxlength: 800, inputmode: 'email', spellcheck: 'false' }), t('siteEdit.footerEmailHint')),
          field(t('blocks.website'), input(b, 'website', { inputmode: 'url', spellcheck: 'false', placeholder: 'https://…' }))];
    }
  }

  function draw() {
    list.replaceChildren(...blocks.map((b, i) => h('li', { class: `bk-ed bk-ed--${b.type}` },
      h('div', { class: 'bk-ed__head' },
        icon(ICONS[b.type]),
        h('strong', {}, `${i + 1}. ${t(`blocks.type.${b.type}`)}`),
        h('span', { class: 'bk-ed__tools' },
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('blocks.up'), title: t('blocks.up'), disabled: i === 0, onclick: () => move(i, -1) }, icon('chevron-left', 'bk-ed__up')),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('blocks.down'), title: t('blocks.down'), disabled: i === blocks.length - 1, onclick: () => move(i, 1) }, icon('chevron-right', 'bk-ed__down')),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('blocks.remove'), title: t('blocks.remove'), onclick: () => { blocks.splice(i, 1); draw(); } }, icon('trash')))),
      h('p', { class: 'field__error', 'data-error-for': `blocks.${i}`, hidden: true }),
      h('div', { class: 'bk-ed__fields' }, ...fields(b)))));
    adders.querySelectorAll('button').forEach((btn) => { btn.disabled = blocks.length >= MAX_BLOCKS; });
  }

  return {
    set(next) {
      blocks = (Array.isArray(next) ? next : []).map((b) => {
        const out = { ...blank(b.type), ...b, ...(b.type === 'contact' ? { emailText: (b.email || []).join(', ') } : {}) };
        for (const [key, joiner] of Object.entries(LANG_KEYS)) if (key in out) out[key] = asLangText(b[key] !== undefined ? b[key] : out[key], joiner);
        delete out.lang;
        return out;
      });
      draw();
    },
    /** The blocks as the server takes them: plain fields only. */
    get() {
      return blocks.map((b) => {
        const out = { ...b };
        delete out.imageUrl;
        delete out.videoUrl;
        if (b.type === 'contact') {
          out.email = b.emailText !== undefined ? b.emailText : (b.email || []).join(', ');
          delete out.emailText;
        }
        if (b.type === 'list') delete out.groups;
        return out;
      });
    },
  };
}
