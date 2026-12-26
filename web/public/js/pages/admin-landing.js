// Admin back office → Front page: switch the public page at "/" on or off, banner pictures (one per
// language), the two big buttons, social links and the footer line. Applies at once (server/lib/landing.js).
import { api, uploadFile } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, langLabel, languageName, requiredLanguage, textLine, readLines } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { UPLOAD_RULES } from '../core/upload-rules.js';
import { uploadErrorText } from '../components/file-dialog.js';
import { confirmBox } from '../components/confirm.js';

const form = $('#landing-form');
const LANGS = ['th', 'en'];
const BUTTONS = ['news', 'programs'];
const SOCIAL = [['facebook', 'Facebook'], ['x', 'X'], ['youtube', 'YouTube'], ['instagram', 'Instagram'], ['tiktok', 'TikTok'], ['line', 'LINE']];
let onChange = () => {};

export async function setUpLanding({ onChange: changed } = {}) {
  onChange = changed || (() => {});
  build();
  render(await api('/admin/landing'));
  form.hidden = false;
  form.addEventListener('submit', save);
}

// ---------- Building the form ----------

const idFor = (path) => `lp-${path.replace(/\./g, '-')}`;

function field(path, label, { url = false, placeholder = '', max = 200 } = {}) {
  const id = idFor(path);
  const lang = (/.(en|th)$/.exec(path) || [])[1];
  return h('div', { class: 'field', ...(lang ? { 'data-lang': lang } : {}) },
    h('label', { class: 'field__label', for: id }, label),
    h('input', {
      class: 'field__input', id, 'data-lp': path, autocomplete: 'off', maxlength: url ? 2000 : max, placeholder,
      ...(url ? { inputmode: 'url', spellcheck: 'false' } : {}),
    }),
    h('p', { class: 'field__error', 'data-error-for': path, hidden: true }));
}

function toggle(path, label) {
  return h('label', { class: 'switch' },
    h('input', { type: 'checkbox', 'data-lp': path }),
    h('span', { class: 'switch__track', 'aria-hidden': 'true' }),
    h('span', {}, label));
}

/** Thai and English boxes for one text. */
const pair = (path, labelKey, max, need = '') => LANGS.map((lang) => field(`${path}.${lang}`, langLabel(t(labelKey), lang, { need }), { max }));

function build() {
  $('#lp-programs').placeholder = textLine({ th: 'คณะวิศวกรรมศาสตร์', en: 'Faculty of Engineering' }, '/programs/engineering');
  $('#lp-banners').replaceChildren(...LANGS.map((lang) => h('div', { class: 'landing__banner', 'data-banner': lang, 'data-lang': lang },
    h('span', { class: 'landing__banner-lang' }, languageName(lang)),
    h('div', { class: 'landing__preview' }),
    h('div', { class: 'landing__banner-actions' },
      h('label', { class: 'btn btn--outline btn--sm' }, icon('camera'), h('span', {}, t('admin.landing.bannerUpload')),
        h('input', { type: 'file', accept: UPLOAD_RULES.banner.accept, hidden: true, onchange: (e) => upload(lang, e.target) })),
      h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', 'data-remove': lang, onclick: () => removeBanner(lang) },
        icon('trash'), h('span', {}, t('admin.landing.bannerRemove')))),
  )));

  $('#lp-hero-texts').replaceChildren(...pair('hero.title', 'admin.landing.heroTitle', 80), ...pair('hero.subtitle', 'admin.landing.heroSubtitle', 200),
    ...pair('hero.alt', 'admin.landing.heroAlt', 200), toggle('hero.cover', t('admin.landing.heroCover')), toggle('hero.aiPicture', t('admin.landing.heroAiPicture')));

  $('#lp-buttons').replaceChildren(...BUTTONS.map((key) => h('div', { class: 'landing__button' },
    h('div', { class: 'landing__button-head' },
      h('strong', {}, t(`admin.landing.button.${key}`)),
      toggle(`buttons.${key}.enabled`, t('admin.landing.show'))),
    h('p', { class: 'field__error', 'data-error-for': `buttons.${key}.title`, hidden: true }),
    h('div', { class: 'field-grid' },
      ...pair(`buttons.${key}.title`, 'admin.landing.buttonTitle', 60, 'required'),
      ...pair(`buttons.${key}.subtitle`, 'admin.landing.buttonSubtitle', 120)),
    field(`buttons.${key}.url`, t('admin.landing.link'), { url: true, placeholder: `/${key}  ·  https://…` }),
  )));

  $('#lp-social').replaceChildren(...SOCIAL.map(([key, name]) => h('div', { class: 'landing__social-row' },
    toggle(`social.${key}.enabled`, name),
    field(`social.${key}.url`, t('admin.landing.socialLink', { name }), { url: true, placeholder: 'https://' }),
  )));

  $('#lp-footer').replaceChildren(...pair('footer.copyright', 'admin.landing.copyright', 200));
}

// ---------- Filling and reading ----------

const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  keys.slice(0, -1).forEach((k) => { o = o[k] = o[k] || {}; });
  o[keys[keys.length - 1]] = value;
}

function render(data) {
  form.querySelectorAll('[data-lp]').forEach((el) => {
    const value = getPath(data, el.dataset.lp);
    if (el.type === 'checkbox') el.checked = Boolean(value);
    else el.value = value ?? '';
  });
  shownPrograms = (data.programs || {}).list || [];
  $('#lp-programs').value = programsToText(shownPrograms);
  renderBanners(data.hero.banner);
}

// Faculties as text, one per line: one name per language that is on, then the link
let shownPrograms = [];
const programsToText = (list) => list.map((p) => textLine(p.name, p.url)).join('\n');
function programsFromText(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return readLines(lines, shownPrograms).map(({ text: name, rest }) => ({ name, url: rest[0] || '' }));
}

function renderBanners(banner) {
  for (const lang of LANGS) {
    const slot = form.querySelector(`[data-banner="${lang}"]`);
    const url = banner[lang];
    slot.querySelector('.landing__preview').replaceChildren(url
      ? h('img', { src: url, alt: '' })
      : h('span', { class: 'landing__empty' }, t('admin.landing.bannerNone')));
    slot.querySelector('[data-remove]').hidden = !url;
  }
}

function collect() {
  const out = {};
  form.querySelectorAll('[data-lp]').forEach((el) => setPath(out, el.dataset.lp, el.type === 'checkbox' ? el.checked : el.value.trim()));
  out.programs = { list: programsFromText($('#lp-programs').value) };
  return out;
}

function clearErrors() {
  form.querySelectorAll('[data-error-for]').forEach((p) => { p.hidden = true; p.textContent = ''; });
  form.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
  $('#landing-error').hidden = true;
}

function showErrors(fields) {
  let first = null;
  for (const [path, code] of Object.entries(fields)) {
    const box = form.querySelector(`[data-error-for="${path}"]`);
    if (box) {
      box.textContent = t(`admin.landing.error.${code}`, { language: languageName(requiredLanguage()) });
      box.hidden = false;
    }
    const input = path.startsWith('programs.') ? $('#lp-programs')
      : form.querySelector(`[data-lp="${path}"]`) || form.querySelector(`[data-lp="${path}.${requiredLanguage()}"]`);
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      first = first || input;
    }
  }
  $('#landing-error').textContent = t('admin.saveInvalid');
  $('#landing-error').hidden = false;
  if (first) first.focus();
}

async function save(event) {
  event.preventDefault();
  clearErrors();
  const button = $('#landing-save');
  button.setAttribute('aria-busy', 'true');
  try {
    render(await api('/admin/landing', { method: 'POST', body: collect() }));
    toast(t('admin.landing.saved'));
    onChange();
  } catch (err) {
    if (err.code === 'invalid_settings' && err.data && err.data.fields) showErrors(err.data.fields);
    else toast(errorText(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

// ---------- Banner pictures ----------

async function upload(lang, input) {
  const file = input.files && input.files[0];
  input.value = '';
  if (!file) return;
  const slot = form.querySelector(`[data-banner="${lang}"]`);
  slot.setAttribute('aria-busy', 'true');
  try {
    const data = await uploadFile(`/admin/landing/banner/${lang}`, file, 'banner');
    renderBanners(data.hero.banner);
    toast(t('admin.landing.bannerSaved'));
    onChange();
  } catch (err) {
    toast(err.code === 'banner_not_wide' ? t('admin.landing.bannerNotWide') : uploadErrorText(err), { tone: 'error' });
  } finally {
    slot.removeAttribute('aria-busy');
  }
}

async function removeBanner(lang) {
  if (!(await confirmBox(t('admin.landing.bannerRemoveConfirm'), { danger: true }))) return;
  try {
    const data = await api(`/admin/landing/banner/${lang}/delete`, { method: 'POST', body: {} });
    renderBanners(data.hero.banner);
    toast(t('admin.landing.bannerRemoved'));
    onChange();
  } catch (err) {
    toast(errorText(err), { tone: 'error' });
  }
}
