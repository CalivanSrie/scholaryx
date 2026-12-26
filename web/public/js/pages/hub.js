// HUB — document library: search, categories, most used, request button
import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon, debounce } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { itemCard } from '../components/item-card.js';
import { skeletons, emptyState, errorState } from '../components/states.js';

const state = { q: '', category: new URLSearchParams(location.search).get('category') || '' };
let categories = [];
let seq = 0;
// The most used ones show at the top; the full list below leaves them out so nothing appears twice.
let popular = Promise.resolve(new Set());

start(async () => {
  await boot({ page: 'hub', titleKey: 'hub.pageTitle' });

  const search = $('#search');
  search.addEventListener('input', debounce(() => {
    state.q = search.value.trim();
    refresh();
  }));

  popular = loadPopular();
  await loadCategories();
  refresh();
});

async function loadCategories() {
  try {
    categories = (await api('/categories')).categories;
  } catch {
    categories = [];
  }
  const options = [{ id: '', name: t('common.all'), icon: 'grid' }, ...categories];
  $('#cat-list').replaceChildren(
    ...options.map((c) => {
      const btn = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(state.category === c.id), dataset: { id: c.id } },
        icon(c.icon || 'docs'), pick(c.name));
      btn.addEventListener('click', () => {
        state.category = c.id;
        $('#cat-list').querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === c.id)));
        refresh();
      });
      return btn;
    }),
  );
}

function refresh() {
  $('#popular-section').hidden = Boolean(state.q || state.category);
  const cat = categories.find((c) => c.id === state.category);
  $('#list-title').textContent = cat ? pick(cat.name) : t('hub.allDocs');
  loadList();
}

async function loadPopular() {
  const list = $('#popular-list');
  list.replaceChildren(...skeletons(3, 'card'));
  try {
    const { items } = await api('/items?sort=popular&limit=3');
    list.replaceChildren(...items.map((item) => itemCard(item, { allowSubmit: true })));
    return new Set(items.map((i) => i.id));
  } catch (err) {
    list.replaceChildren(errorState(() => { popular = loadPopular(); }, err));
    return new Set();
  }
}

async function loadList() {
  const list = $('#doc-list');
  const mine = ++seq;
  list.replaceChildren(...skeletons(4, 'card'));
  const qs = new URLSearchParams({ sort: 'name' });
  if (state.q) qs.set('q', state.q);
  if (state.category) qs.set('category', state.category);
  try {
    const [{ items: all }, top] = await Promise.all([api(`/items?${qs}`), popular]);
    if (mine !== seq) return;
    const items = $('#popular-section').hidden ? all : all.filter((i) => !top.has(i.id));
    list.replaceChildren(
      ...(items.length
        ? items.map((item) => itemCard(item, { allowSubmit: true }))
        : [emptyState(state.q ? t('common.noResults', { q: state.q }) : t('common.empty'))]),
    );
  } catch (err) {
    if (mine === seq) list.replaceChildren(errorState(loadList, err));
  }
}
