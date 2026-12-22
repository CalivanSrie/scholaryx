import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, getLang, enabledLanguages, defaultLanguage } from '../core/i18n.js';
import { formatNumber } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';

const PAGE = 20;
const ERRORS = {
  translator_not_configured: 'translate.error.notConfigured',
  translate_not_public: 'translate.error.notPublic',
  translate_nothing: 'translate.error.nothing',
  translate_too_long: 'translate.error.tooLong',
  translate_limit: 'translate.error.limit',
  translate_timeout: 'translate.error.timeout',
  translate_unreachable: 'translate.error.unreachable',
  translate_key_rejected: 'translate.error.keyRejected',
  translate_busy: 'translate.error.busy',
  translate_refused: 'translate.error.refused',
  translate_lost_markup: 'translate.error.lostMarkup',
  translate_failed: 'translate.error.failed',
  translation_exists: 'translate.error.exists',
  sign_in_again: 'proof.signInAgain',
};
const errorFor = (err) => (err && ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));
const state = { data: null, items: [], lang: 'en', source: '', english: 0, onChange: () => {} };

const textOf = (v) => {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  return v[getLang()] || v.en || v.th || '';
};
const langName = (code) => t(`translate.lang.${code}`);
const otherLang = (lang) => (state.data && state.data.langs.find((l) => l !== lang)) || (lang === 'th' ? 'en' : 'th');

function query(offset) {
  const qs = new URLSearchParams({ lang: state.lang, offset: String(offset), limit: String(PAGE) });
  if (state.source) qs.set('source', state.source);
  return `/admin/translate/missing?${qs}`;
}

export async function setUpTranslations({ onChange } = {}) {
  state.onChange = onChange || (() => {});
  const drop = () => {
    document.querySelectorAll('#admin-tabs [data-view="translations"]').forEach((el) => el.remove());
    const section = $('#translations');
    if (section) section.remove();
  };
  if (!enabledLanguages().some((l) => l.code === state.lang)) state.lang = defaultLanguage();
  try {
    state.data = await api(query(0));
  } catch {
    return drop();
  }
  state.items = state.data.items;
  $('#translate-lang').replaceChildren(...state.data.langs.map((l) => h('option', { value: l, selected: l === state.lang }, langName(l))));
  $('#translate-lang').addEventListener('change', (e) => {
    state.lang = e.target.value;
    reload();
  });
  $('#translate-source').addEventListener('change', (e) => {
    state.source = e.target.value;
    reload();
  });
  $('#translate-more').addEventListener('click', more);
  draw();
  state.english = state.data.count;
  showOverview(state.english);
  $('#translations').hidden = false;
  return undefined;
}

function showOverview(count) {
  const note = $('#translate-note');
  if (!note) return;
  if (!count) {
    note.hidden = true;
    note.replaceChildren();
    return;
  }
  note.replaceChildren(h('p', { class: 'ov-alert translate-note__text', role: 'note' },
    icon('info'),
    h('span', {}, t('translate.overview', { count: formatNumber(count) }), ' ',
      h('a', { class: 'link', href: '#translations' }, t('translate.overviewOpen')))));
  note.hidden = false;
}

async function reload() {
  try {
    state.data = await api(query(0));
  } catch (err) {
    toast(errorFor(err), { tone: 'error' });
    return;
  }
  state.items = state.data.items;
  draw();
  if (state.lang === 'en' && !state.source) {
    state.english = state.data.count;
    showOverview(state.english);
  }
}

async function more() {
  const button = $('#translate-more');
  button.setAttribute('aria-busy', 'true');
  try {
    const next = await api(query(state.items.length));
    state.data = { ...next, items: next.items };
    state.items = state.items.concat(next.items);
    draw();
  } catch (err) {
    toast(errorFor(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

function draw() {
  const d = state.data;
  $('#translate-source').replaceChildren(
    h('option', { value: '' }, t('translate.allSources')),
    ...d.sources.map((s) => h('option', { value: s.key, selected: s.key === state.source }, `${textOf(s.name)} (${formatNumber(s.count)})`)),
  );
  $('#translate-mode').textContent = d.draft ? t('translate.privacy') : t('translate.noKey');
  $('#translate-count').textContent = d.count ? t('translate.count', { count: formatNumber(d.count), lang: langName(state.lang) }) : t('translate.empty', { lang: langName(state.lang) });
  $('#translate-list').replaceChildren(...state.items.map(row));
  $('#translate-more').hidden = state.items.length >= d.count;
}

function row(x) {
  const to = state.lang;
  const from = otherLang(to);
  const original = x.value[from] || '';
  const fieldId = `tr-${x.source}-${x.id}-${x.path}`.replace(/[^\w-]/g, '_');
  const input = x.multiline
    ? h('textarea', { class: 'field__input field__input--area translation__input', id: fieldId, rows: 4, maxlength: x.max, lang: to })
    : h('input', { class: 'field__input translation__input', id: fieldId, type: 'text', maxlength: x.max, lang: to, autocomplete: 'off' });
  const hint = h('p', { class: 'field__hint translation__hint', 'aria-live': 'polite' });
  const save = h('button', { type: 'button', class: 'btn btn--primary btn--sm' }, t('translate.save'));
  const actions = [save];
  let draft = null;
  if (state.data.draft && x.canDraft) {
    draft = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, icon('pen'), h('span', {}, t('translate.draft')));
    actions.unshift(draft);
  } else if (state.data.draft && !x.public) {
    hint.textContent = t('translate.notPublic');
  }
  const li = h('li', { class: 'translation' },
    h('div', { class: 'translation__head' },
      h('span', { class: 'translation__chip' }, textOf(x.sourceName)),
      h('p', { class: 'translation__label' }, textOf(x.label) || x.id),
      h('span', { class: 'translation__field' }, textOf(x.name))),
    h('div', { class: 'translation__pair' },
      h('div', { class: 'translation__side' },
        h('p', { class: 'field__label' }, t('translate.original', { lang: langName(from) })),
        h('p', { class: 'translation__original', lang: from }, original)),
      h('div', { class: 'field translation__side', 'data-lang': to },
        h('label', { class: 'field__label', for: fieldId }, t('translate.target', { lang: langName(to) })),
        input)),
    hint,
    h('div', { class: 'translation__actions' }, actions));

  if (draft) {
    draft.addEventListener('click', async () => {
      if (input.value.trim() && !(await confirmBox(t('translate.replaceDraft')))) return;
      draft.setAttribute('aria-busy', 'true');
      save.setAttribute('aria-busy', 'true');
      hint.textContent = t('translate.drafting');
      try {
        const r = await api('/admin/translate/draft', { method: 'POST', body: { source: x.source, id: x.id, path: x.path, from, to } });
        input.value = r.text;
        hint.textContent = t('translate.drafted');
        state.onChange();
        input.focus();
      } catch (err) {
        hint.textContent = errorFor(err);
      } finally {
        draft.removeAttribute('aria-busy');
        save.removeAttribute('aria-busy');
      }
    });
  }

  save.addEventListener('click', async () => {
    const text = input.value.trim();
    if (!text) {
      hint.textContent = t('translate.error.empty');
      input.focus();
      return;
    }
    save.setAttribute('aria-busy', 'true');
    if (draft) draft.setAttribute('aria-busy', 'true');
    try {
      await withProof((proof) => api('/admin/translate/save', { method: 'POST', body: { source: x.source, id: x.id, path: x.path, lang: to, text, ...proof } }));
      toast(t('translate.saved'));
      state.items = state.items.filter((i) => i !== x);
      state.data = { ...state.data, count: Math.max(0, state.data.count - 1), sources: state.data.sources.map((s) => (s.key === x.source ? { ...s, count: Math.max(0, s.count - 1) } : s)) };
      draw();
      if (to === 'en') {
        state.english = Math.max(0, state.english - 1);
        showOverview(state.english);
      }
      state.onChange();
    } catch (err) {
      hint.textContent = errorFor(err);
      save.removeAttribute('aria-busy');
      if (draft) draft.removeAttribute('aria-busy');
    }
  });
  return li;
}
