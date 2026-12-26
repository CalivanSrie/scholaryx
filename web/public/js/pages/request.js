// REQ — forms: filter by category, download, submit, usage count
import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, debounce } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { itemCard } from '../components/item-card.js';
import { skeletons, emptyState, errorState } from '../components/states.js';

const state = { q: '', category: '' };
let seq = 0;

start(async () => {
  await boot({ page: 'request', titleKey: 'req.pageTitle' });

  const search = $('#search');
  search.addEventListener('input', debounce(() => {
    state.q = search.value.trim();
    loadList();
  }));

  await renderFilters();
  loadList();
});

async function renderFilters() {
  let categories = [];
  try {
    categories = (await api('/categories')).categories;
  } catch {
    categories = [];
  }
  const options = [{ id: '', name: t('common.all') }, ...categories];
  const wrap = $('#filters');
  wrap.replaceChildren(
    ...options.map((c) => {
      const chip = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(c.id === state.category), dataset: { id: c.id } }, pick(c.name));
      chip.addEventListener('click', () => {
        state.category = c.id;
        wrap.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === c.id)));
        loadList();
      });
      return chip;
    }),
  );
}

async function loadList() {
  const list = $('#form-list');
  const mine = ++seq;
  list.replaceChildren(...skeletons(4));
  const qs = new URLSearchParams({ kind: 'form', sort: 'popular' });
  if (state.q) qs.set('q', state.q);
  if (state.category) qs.set('category', state.category);
  try {
    const { items } = await api(`/items?${qs}`);
    if (mine !== seq) return;
    list.replaceChildren(
      ...(items.length
        ? items.map((item) => itemCard(item, { allowSubmit: true }))
        : [emptyState(state.q ? t('common.noResults', { q: state.q }) : t('common.empty'))]),
    );
  } catch (err) {
    if (mine === seq) list.replaceChildren(errorState(loadList, err));
  }
}
