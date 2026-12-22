import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';

const KEY = /^[A-Za-z][A-Za-z0-9_-]{0,29}$/;
let onChange = () => {};

const field = (id, label, control) => h('div', { class: 'field reclists__field' }, h('label', { class: 'field__label', for: id }, label), control);

function rowOf(list, item, index) {
  const id = `reclists-${list}-${index}`;
  const fresh = item.used === undefined;
  const code = fresh
    ? h('input', { class: 'field__input', id: `${id}-key`, maxlength: 30, autocomplete: 'off', spellcheck: 'false' })
    : h('code', { class: 'reclists__code', id: `${id}-key` }, item.key);
  const en = h('input', { class: 'field__input', id: `${id}-en`, maxlength: 120, autocomplete: 'off', value: (item.name && item.name.en) || '' });
  const th = h('input', { class: 'field__input', id: `${id}-th`, maxlength: 120, autocomplete: 'off', value: (item.name && item.name.th) || '' });
  const hidden = h('input', { type: 'checkbox', id: `${id}-hidden`, checked: Boolean(item.hidden) });
  const li = h('li', { class: 'reclists__row' });
  const meta = [
    item.builtIn ? h('span', { class: 'status-tag role-chip' }, t('reclists.builtIn')) : null,
    fresh ? null : h('span', { class: 'reclists__used' }, item.used ? t('reclists.used', { count: item.used }) : t('reclists.unused')),
  ].filter(Boolean);
  const blocked = item.builtIn || item.used > 0;
  const remove = blocked
    ? h('button', { type: 'button', class: 'btn btn--outline btn--sm', disabled: true, title: t('reclists.removeBlocked') }, t('reclists.remove'))
    : h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => { li.remove(); } }, t('reclists.remove'));
  li.append(
    field(`${id}-key`, t('reclists.code'), code),
    field(`${id}-en`, t('reclists.nameEn'), en),
    field(`${id}-th`, t('reclists.nameTh'), th),
    h('label', { class: 'check reclists__hide', for: `${id}-hidden` }, hidden, h('span', {}, t('reclists.hidden'))),
    h('div', { class: 'reclists__meta' }, meta, remove),
  );
  li.read = () => ({
    key: fresh ? code.value.trim() : item.key,
    name: { en: en.value.trim(), th: th.value.trim() },
    ...(hidden.checked ? { hidden: true } : {}),
    fresh,
  });
  return li;
}

function problemText(err) {
  const fields = (err && err.data && err.data.fields) || {};
  const first = Object.entries(fields)[0];
  if (!first) return errorText(err);
  const [where, code] = first;
  if (code === 'taken') return t('reclists.error.taken');
  if (where.endsWith('.name')) return t('reclists.error.name');
  if (where.endsWith('.key')) return t('reclists.error.code');
  return errorText(err);
}

function listCard(entry) {
  const rows = h('ul', { class: 'reclists__rows' });
  const message = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const add = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, t('reclists.add'));
  const save = h('button', { type: 'button', class: 'btn btn--primary' }, t('reclists.save'));
  let count = 0;
  const put = (item) => {
    const row = rowOf(entry.list, item, count);
    count += 1;
    rows.append(row);
    return row;
  };
  entry.items.forEach(put);
  add.addEventListener('click', () => {
    const row = put({ key: '', name: { en: '', th: '' }, builtIn: false });
    row.querySelector('input').focus();
  });
  save.addEventListener('click', async () => {
    message.hidden = true;
    const items = [...rows.children].map((li) => li.read());
    if (items.some((x) => x.fresh && !KEY.test(x.key))) {
      message.textContent = t('reclists.error.code');
      message.hidden = false;
      return;
    }
    save.setAttribute('aria-busy', 'true');
    try {
      await withProof((proof) => api('/admin/records/lists', {
        method: 'POST', body: { list: entry.list, items: items.map(({ fresh, ...rest }) => rest), ...proof },
      }));
      toast(t('reclists.saved'));
      onChange();
      await render();
    } catch (err) {
      if (err && err.code !== 'cancelled') {
        message.textContent = problemText(err);
        message.hidden = false;
      }
    } finally {
      save.removeAttribute('aria-busy');
    }
  });
  return h('section', { class: 'reclists__list', 'aria-labelledby': `reclists-h-${entry.list}` },
    h('h3', { class: 'reclists__heading', id: `reclists-h-${entry.list}` }, t(`reclists.list.${entry.list}`)),
    h('p', { class: 'field__hint' }, t('reclists.codeHint')),
    rows, message, h('div', { class: 'reclists__bar' }, add, save));
}

async function render() {
  const data = await api('/admin/records/lists');
  $('#reclists-lists').replaceChildren(...data.lists.map(listCard));
}

function drop() {
  document.querySelectorAll('#admin-tabs [data-view="reclists"]').forEach((el) => el.remove());
  $('#reclists')?.remove();
}

export async function setUpRecordLists({ onChange: changed } = {}) {
  onChange = changed || (() => {});
  try {
    await render();
  } catch {
    drop();
    return;
  }
  $('#reclists').hidden = false;
}
