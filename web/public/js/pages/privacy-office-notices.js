import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, formatDate, langLabel } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';
import { noticeBody, noticeTitle } from './privacy-notice-part.js';
import { cardTable } from '../components/table-cards.js';

const AUDIENCES = ['everyone', 'students', 'staff'];
const DOCS = { privacy: 'privacy.office.doc.privacy', terms: 'privacy.office.doc.terms', cookies: 'privacy.office.doc.cookies' };
const KINDS = ['heading', 'paragraph', 'list'];
const MAX_BLOCKS = 200;

function field(label, input, hint = '') {
  const id = `pn-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input, hint ? h('p', { class: 'field__hint' }, hint) : '');
}

function fail(box, err) {
  box.textContent = err && err.code === 'invalid_fields' ? t('privacy.office.invalid') : errorText(err);
  box.hidden = false;
}

function preview(n) {
  return h('div', { class: 'po-preview' }, ...['en', 'th'].map((lang) => h('section', { class: 'po-panel', lang },
    h('p', { class: 'po-hint' }, t(`privacy.office.previewIn.${lang}`)),
    h('h3', { class: 'po-subtitle' }, noticeTitle(n, lang)),
    noticeBody(n, lang))));
}

function blockEditor(list, block, redraw) {
  const kind = h('select', {}, ...KINDS.map((k) => h('option', { value: k, selected: k === block.kind }, t(`privacy.office.block.${k}`))));
  const en = h('textarea', { rows: '4', maxlength: '4000' }, block.text.en || '');
  const th = h('textarea', { rows: '4', maxlength: '4000' }, block.text.th || '');
  kind.addEventListener('change', () => { block.kind = kind.value; });
  en.addEventListener('input', () => { block.text.en = en.value; });
  th.addEventListener('input', () => { block.text.th = th.value; });
  const move = (d) => {
    const i = list.indexOf(block);
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    redraw();
  };
  const btn = (label, fn, disabled = false) => {
    const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm', disabled }, label);
    b.addEventListener('click', fn);
    return b;
  };
  const i = list.indexOf(block);
  return h('li', { class: 'po-panel' },
    field(t('privacy.office.blockKind'), kind, block.kind === 'list' ? t('privacy.office.listHint') : ''),
    field(langLabel(t('privacy.office.textField'), 'en', { need: 'required' }), en), field(langLabel(t('privacy.office.textField'), 'th'), th),
    h('div', { class: 'po-actions' },
      btn(t('privacy.office.up'), () => move(-1), i === 0),
      btn(t('privacy.office.down'), () => move(1), i === list.length - 1),
      btn(t('privacy.office.removeBlock'), () => {
        list.splice(list.indexOf(block), 1);
        redraw();
      }, list.length < 2)));
}

function editor(box, n, back) {
  const draft = !n || n.status === 'draft';
  const state = {
    kind: n && DOCS[n.kind] ? n.kind : 'privacy',
    audience: n ? n.audience : 'everyone',
    title: { en: n ? n.title.en || '' : '', th: n ? n.title.th || '' : '' },
    blocks: n ? n.blocks.map((b) => ({ kind: b.kind, text: { en: b.text.en || '', th: b.text.th || '' } })) : [{ kind: 'paragraph', text: { en: '', th: '' } }],
  };
  const error = h('p', { class: 'po-warn', role: 'alert', hidden: true });
  const backBtn = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('privacy.office.back'));
  backBtn.addEventListener('click', back);
  if (!draft) {
    box.replaceChildren(h('div', { class: 'po-actions' }, backBtn),
      h('p', { class: 'po-hint' }, t('privacy.office.noticeMeta', { number: n.number, status: t(`privacy.office.noticeStatus.${n.status}`), date: n.publishedAt ? formatDate(n.publishedAt) : '-' })),
      preview(n));
    return;
  }
  const docKind = h('select', {}, ...Object.entries(DOCS).map(([k, key]) => h('option', { value: k, selected: k === state.kind }, t(key))));
  const audience = h('select', { disabled: state.kind !== 'privacy' }, ...AUDIENCES.map((a) => h('option', { value: a, selected: a === state.audience }, t(`privacy.audience.${a}`))));
  const titleEn = h('input', { type: 'text', maxlength: '160', value: state.title.en });
  const titleTh = h('input', { type: 'text', maxlength: '160', value: state.title.th });
  docKind.addEventListener('change', () => {
    state.kind = docKind.value;
    if (state.kind !== 'privacy') {
      state.audience = 'everyone';
      audience.value = 'everyone';
    }
    audience.disabled = state.kind !== 'privacy';
  });
  audience.addEventListener('change', () => { state.audience = audience.value; });
  titleEn.addEventListener('input', () => { state.title.en = titleEn.value; });
  titleTh.addEventListener('input', () => { state.title.th = titleTh.value; });
  const list = h('ol', { class: 'po-blocks' });
  const shown = h('div', { class: 'po-preview-box', 'aria-live': 'polite' });
  const redraw = () => list.replaceChildren(...state.blocks.map((b) => blockEditor(state.blocks, b, redraw)));
  redraw();
  const add = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('privacy.office.addBlock'));
  add.addEventListener('click', () => {
    if (state.blocks.length >= MAX_BLOCKS) return;
    state.blocks.push({ kind: 'paragraph', text: { en: '', th: '' } });
    redraw();
  });
  const showPreview = h('button', { type: 'button', class: 'btn btn--outline' }, t('privacy.office.preview'));
  showPreview.addEventListener('click', () => shown.replaceChildren(preview(state)));
  let current = n;
  const body = () => ({ kind: state.kind, audience: state.audience, title: { ...state.title }, blocks: state.blocks.map((b) => ({ kind: b.kind, text: { ...b.text } })) });
  const save = async () => {
    const out = current
      ? await api(`/privacy/office/notices/${encodeURIComponent(current.id)}`, { method: 'PUT', body: { version: current.version, ...body() } })
      : await api('/privacy/office/notices', { method: 'POST', body: body() });
    current = out.notice;
    return current;
  };
  const saveBtn = h('button', { type: 'submit', class: 'btn btn--outline' }, t('privacy.office.saveDraft'));
  const publishBtn = h('button', { type: 'button', class: 'btn btn--primary' }, t('privacy.office.publish'));
  const form = h('form', { class: 'po-panel' },
    h('h2', { class: 'po-title' }, current ? t('privacy.office.editNotice') : t('privacy.office.newNotice')),
    h('p', { class: 'po-hint' }, t('privacy.office.noticeNote')),
    field(t('privacy.office.docKind'), docKind, t('privacy.office.docKindHint')),
    field(t('privacy.office.audience'), audience),
    field(langLabel(t('privacy.office.titleField'), 'en', { need: 'required' }), titleEn), field(langLabel(t('privacy.office.titleField'), 'th'), titleTh),
    h('h3', { class: 'po-subtitle' }, t('privacy.office.blocks')),
    list,
    h('div', { class: 'po-actions' }, add),
    error,
    h('div', { class: 'po-actions' }, saveBtn, showPreview, publishBtn),
    h('p', { class: 'po-hint' }, t('privacy.office.publishNote')));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      await save();
      error.textContent = t('privacy.office.saved');
      error.hidden = false;
    } catch (err) {
      fail(error, err);
    }
  });
  publishBtn.addEventListener('click', async () => {
    error.hidden = true;
    try {
      const saved = await save();
      await withProof((proof) => api(`/privacy/office/notices/${encodeURIComponent(saved.id)}/publish`, { method: 'POST', body: { version: saved.version, ...proof } }));
      back();
    } catch (err) {
      fail(error, err);
    }
  });
  box.replaceChildren(h('div', { class: 'po-actions' }, backBtn), form, shown);
}

export async function render(box) {
  const list = async () => {
    const data = await api('/privacy/office/notices');
    const add = h('button', { type: 'button', class: 'btn btn--primary' }, t('privacy.office.newNotice'));
    add.addEventListener('click', () => editor(box, null, () => list().catch((err) => fail(message, err))));
    const message = h('p', { class: 'po-warn', role: 'alert', hidden: true });
    const rows = data.items.map((n) => {
      const label = [t(DOCS[n.kind] || DOCS.privacy), n.number ? `#${n.number}` : ''].filter(Boolean).join(' ');
      const open = h('button', { type: 'button', class: 'po-link', 'aria-label': `${t(n.status === 'draft' ? 'privacy.office.edit' : 'privacy.office.view')} ${label}` }, label);
      open.addEventListener('click', () => editor(box, n, () => list().catch((err) => fail(message, err))));
      return h('tr', {},
        h('td', {}, open),
        h('td', {}, t(`privacy.audience.${n.audience}`)),
        h('td', {}, noticeTitle(n) || '-'),
        h('td', {}, t(`privacy.office.noticeStatus.${n.status}`)),
        h('td', {}, n.acked === null ? '-' : String(n.acked)),
        h('td', {}, h('time', { datetime: n.updatedAt }, formatDate(n.updatedAt, { withTime: true }))));
    });
    box.replaceChildren(
      h('p', { class: 'po-hint' }, t('privacy.office.noticesNote')),
      h('div', { class: 'po-actions' }, add),
      message,
      data.items.length ? h('div', { class: 'table-scroll po-scroll', tabindex: '0' }, cardTable(h('table', { class: 'data-table po-table' },
        h('thead', {}, h('tr', {}, ...['kind', 'audience', 'title', 'status', 'acked', 'updated'].map((c) => h('th', { scope: 'col' }, t(`privacy.office.notCol.${c}`))))),
        h('tbody', {}, ...rows)))) : h('p', { class: 'empty' }, t('privacy.office.noNotices')));
  };
  await list();
}
